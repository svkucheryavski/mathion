// The shared underline for clickable text with no box (text actions).
import { describe, it, expect } from 'vitest';
import appHeader from '../components/chrome/AppHeader.svelte?raw';
import superuserShell from '../pages/superuser/SuperuserShell.svelte?raw';
import versions from '../pages/editor/VersionsPage.svelte?raw';
import versionEdit from '../pages/editor/VersionEditPage.svelte?raw';
import blockAcc from '../components/editor/BlockAccordion.svelte?raw';
import seqAcc from '../components/editor/SequenceAccordion.svelte?raw';
import choices from '../components/editor/quiz/ChoiceAnswers.svelte?raw';
import card from '../components/editor/quiz/QuestionCard.svelte?raw';
import board from '../components/editor/quiz/board/BoardAnswers.svelte?raw';
import video from '../components/editor/item/VideoBody.svelte?raw';
import logo from '../components/superuser/fields/LogoPicker.svelte?raw';
import finish from '../components/superuser/FinishCard.svelte?raw';
import colours from '../components/superuser/EditColoursDialog.svelte?raw';

const fs = () => process.getBuiltinModule('node:fs');

// The opening <a> or <button> nearest before `marker`, with what follows up to the marker.
function control(src: string, marker: string): string {
  const at = src.indexOf(marker);
  expect(at, marker).toBeGreaterThan(-1);
  const start = Math.max(src.lastIndexOf('<a ', at), src.lastIndexOf('<button ', at));
  const part = src.slice(start, at);
  expect(part, marker).not.toMatch(/<\/(a|button)>/);
  return part;
}

// The component's <style> rules naming `cls`, as "selector { body }" strings.
function rulesNaming(src: string, cls: string): string[] {
  const css = src.slice(src.indexOf('<style>')).replace(/\/\*[\s\S]*?\*\//g, '');
  const out: string[] = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (m[1].includes(cls)) out.push(`${m[1].trim()} { ${m[2].trim()} }`);
  }
  return out;
}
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

describe('authoring places carry the class', () => {
  it.each([
    ['VersionsPage', '>Import from Open edX</button>', versions],
    ['VersionsPage', '>Import a Mathion archive</button>', versions],
    ['VersionsPage', '>{vtitle}</a>', versions],
    ['VersionEditPage', 'Live preview<span', versionEdit],
    ['VersionEditPage', '>version list</a>', versionEdit],
    ['BoardAnswers', '>Change picture…</button>', board],
    ['BoardAnswers', '>Arrange zones…</button>', board],
    ['VideoBody', '>Open in new tab</a>', video],
    ['LogoPicker', '>Remove</button>', logo],
    ['FinishCard', '>Do it now</a>', finish],
    ['FinishCard', '>Keep these values</button>', finish],
    ['EditColoursDialog', '>Course page</a>', colours],
  ])('%s: %s', (_name, marker, src) => {
    // A whole class token, so text-action-label does not count.
    expect(control(src, marker)).toMatch(/class="(?:[^"]*\s)?text-action(?:\s[^"]*)?"/);
  });
});

describe('no own underline left', () => {
  const DECL = /text-decoration|text-underline-offset/;
  it.each([
    ['VersionsPage', versions, ['.add-line', '.vtitle']],
    ['VersionEditPage', versionEdit, ['.add-line', '.live-preview', '.banner a']],
    ['BlockAccordion', blockAcc, ['.add-line']],
    ['SequenceAccordion', seqAcc, ['.add-line']],
    ['ChoiceAnswers', choices, ['.ans-add-btn']],
    ['QuestionCard', card, ['.qexpl-add']],
    ['BoardAnswers', board, ['.board-add', '.board-link']],
    ['VideoBody', video, ['.open-link']],
    ['LogoPicker', logo, ['.im-remove']],
    ['FinishCard', finish, ['.fc-link', '.fc-keep']],
  ])('%s', (_name, src, classes) => {
    for (const cls of classes) for (const r of rulesNaming(src, cls)) expect(r).not.toMatch(DECL);
  });

  it('the editor heading keeps its own look for the course name only', () => {
    expect(rulesNaming(versionEdit, '.editor-heading h1 a')).toEqual([
      '.editor-heading h1 a { color: var(--primary); text-decoration: none; }',
      '.editor-heading h1 a:hover { text-decoration: underline; }',
    ]);
    const others = rulesNaming(versionEdit, '.editor-heading').filter((r) => !r.startsWith('.editor-heading h1 a'));
    for (const r of others) expect(r).not.toMatch(DECL);
  });
});
