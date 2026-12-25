import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  QuizServer, q, renderQuiz, cleanup, settle, cards, byName, typeInto, text, topPanel,
} from './support/quizHarness.svelte';
import { KEY_CONFIRM } from '../lib/quizEdits.svelte';
import type { FormulaSettings } from '../lib/formula/settings';
import { blockPermissions } from '../lib/versionPermissions';

afterEach(cleanup);

const F = (over: Partial<FormulaSettings> = {}): FormulaSettings =>
  ({ variables: [{ name: 'x', low: 1, high: 10 }], samples: 20, tolerance: '0.001%', case_sensitive: false, ...over });
const maths = (over = {}) => q({ id: 1, type: 'text_answer', text_kind: 'math', correct_text: 'x^2/2', formula: F(), ...over });
const chem = (over = {}) => q({ id: 1, type: 'text_answer', text_kind: 'chem', correct_text: 'H2O', ...over });
const plain = (over = {}) => q({ id: 1, type: 'text_answer', correct_text: 'oxygen', ...over });

const pencil = () => byName(cards()[0], 'Edit the answer to question 1')!;
const dialog = () => {
  const p = topPanel();
  return p.querySelector('h2')?.textContent === 'Answer to question 1' ? p : null;
};
const field = (label: string) => dialog()!.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const foot = () => dialog()!.querySelector<HTMLElement>('footer.modal-foot')!;
const writes = (s: QuizServer) => s.writes().filter((c) => c.path === '/api/questions/1').map((c) => c.body);
async function open() { pencil().click(); await settle(); }
async function click(el: HTMLElement | undefined) { el!.click(); await settle(); }
function type(el: HTMLInputElement, v: string) { typeInto(el, v); }

describe('the answer dialog (formula answers)', () => {
  it('opens for a maths answer with its formula, preview, variables and settings', async () => {
    await renderQuiz(new QuizServer([maths()]));
    expect(text(cards()[0].querySelector('.qchip'))).toBe('Text · maths formula');
    await open();
    const f = field('Correct answer');
    expect([f.value, f.maxLength, f.getAttribute('autocapitalize'), f.getAttribute('autocorrect'), f.getAttribute('spellcheck')])
      .toEqual(['x^2/2', 500, 'off', 'off', 'false']);
    expect(dialog()!.querySelector('.formula-box math mfrac')).not.toBeNull();
    expect([field('Low value of x').value, field('High value of x').value]).toEqual(['1', '10']);
    expect([field('Samples').value, field('Tolerance').value]).toEqual(['20', '0.001%']);
    expect(field('Capital letters count').checked).toBe(false);
    expect(text(dialog()!.querySelector('.fa-hint'))).toBe('Checked at 20 random points, within 0.001%.');
  });

  it('adds a row for a new name and saves everything in one PATCH', async () => {
    const s = new QuizServer([maths()]);
    await renderQuiz(s);
    await open();
    type(field('Correct answer'), 'x*y');
    await settle();
    type(field('High value of y'), '5');
    type(field('Samples'), '30');
    type(field('Tolerance'), '0.1%');
    field('Capital letters count').click();
    await click(byName(foot(), 'Save'));
    expect(writes(s)).toEqual([{
      correct_text: 'x*y', text_kind: 'math',
      formula: { variables: [{ name: 'x', low: 1, high: 10 }, { name: 'y', low: 1, high: 5 }], samples: 30, tolerance: '0.1%', case_sensitive: true },
    }]);
    expect(dialog()).toBeNull();
  });

  it('offers e, i, j and pi as variables, off', async () => {
    await renderQuiz(new QuizServer([maths({ correct_text: 'pi*x' })]));
    await open();
    expect(field('Treat pi as a variable').checked).toBe(false);
    field('Treat pi as a variable').click();
    await settle();
    expect(field('Low value of pi').value).toBe('1');
    expect(dialog()!.querySelector('[aria-label="Remove pi"]')).toBeNull();
    field('Treat pi as a variable').click();
    await settle();
    expect(dialog()!.querySelector('input[aria-label="Low value of pi"]')).toBeNull();
  });

  it('switching a draft to plain clears the settings', async () => {
    const s = new QuizServer([maths()]);
    await renderQuiz(s);
    await open();
    await click(dialog()!.querySelector<HTMLInputElement>('input[type="radio"][value="plain"]')!);
    expect(dialog()!.querySelector('input[aria-label="Samples"]')).toBeNull();
    expect(text(dialog()!.querySelector('.fa-hint'))).toBe('Case-insensitive, trimmed match.');
    await click(byName(foot(), 'Save'));
    expect(writes(s)).toEqual([{ correct_text: 'x^2/2', text_kind: 'plain', formula: null }]);
    expect(s.questions[0]!.formula).toBeNull();
    expect(text(cards()[0].querySelector('.qchip'))).toBe('Text');
  });

  it('a draft plain answer opens the dialog, where it can become chemistry', async () => {
    const s = new QuizServer([plain()]);
    await renderQuiz(s);
    await open();
    await click(dialog()!.querySelector<HTMLInputElement>('input[type="radio"][value="chem"]')!);
    type(field('Correct answer'), 'SO4^2-');
    await settle();
    expect(dialog()!.querySelector('.formula-box math')).not.toBeNull();
    await click(byName(foot(), 'Save'));
    expect(writes(s)).toEqual([{ correct_text: 'SO4^2-', text_kind: 'chem' }]);
  });

  it('shows the server refusal in the dialog', async () => {
    const s = new QuizServer([maths()]);
    s.failNext('PATCH', /^\/api\/questions\/1$/, 422, 'The ranges do not suit this formula.');
    await renderQuiz(s);
    await open();
    type(field('Correct answer'), 'sqrt(x)');
    await settle();
    const seen = vi.fn();
    Element.prototype.scrollIntoView = seen;
    await click(byName(foot(), 'Save'));
    expect(text(dialog()!.querySelector('[role="alert"]'))).toBe('The ranges do not suit this formula.');
    expect(seen.mock.contexts.at(-1)).toBe(dialog()!.querySelector('.fa-err'));
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it('a name typed with spaces counts as that name', async () => {
    const s = new QuizServer([maths({ correct_text: 'x+e', formula: F() })]);
    await renderQuiz(s);
    await open();
    expect(field('Treat e as a variable').checked).toBe(false);
    await click(byName(dialog()!, 'Add variable'));
    type(field('Name of variable 2'), ' e ');
    await settle();
    expect(field('Treat e as a variable').checked).toBe(true);
  });

  it('names a range that is not a number before sending', async () => {
    const s = new QuizServer([maths()]);
    await renderQuiz(s);
    await open();
    type(field('Low value of x'), 'one');
    await click(byName(foot(), 'Save'));
    expect(writes(s)).toEqual([]);
    expect(text(dialog()!.querySelector('[role="alert"]'))).toBe('The low value of x must be a number.');
  });
});

const CHEM_EX = 'For example: [Cu(H2O)6]^2+(aq) + 4NH3(aq) <-> [Cu(NH3)4(H2O)2]^2+(aq) + 4H2O(l)';
const CHEM_NOTE = 'A number after an element is its count (H2O). A charge goes after ^, count first (Fe^3+, e^-). '
  + 'States are (s), (l), (g), (aq). * joins a hydrate (CuSO4*5H2O). -> and <-> are the arrows.';

describe('chemistry help in the answer dialog', () => {
  it('maths gets none', async () => {
    await renderQuiz(new QuizServer([maths()]));
    await open();
    expect(dialog()!.querySelector('.chem-help')).toBeNull();
  });
});

describe('the answer dialog in a published block', () => {
  it('has no kind choice and asks before changing the key', async () => {
    const s = new QuizServer([maths()]);
    await renderQuiz(s, { version: { state: 'published' } });
    await open();
    expect(dialog()!.querySelector('input[type="radio"]')).toBeNull();
    type(field('Correct answer'), 'x^2/2+1');
    await click(byName(foot(), 'Save'));
    expect(text(foot())).toContain(KEY_CONFIRM);
    expect(writes(s)).toEqual([]);
    await click(byName(foot(), 'Change key'));
    expect(writes(s)).toEqual([{ correct_text: 'x^2/2+1', formula: F() }]);
  });

  it('a chemistry answer opens the dialog; a plain one keeps the inline edit', async () => {
    await renderQuiz(new QuizServer([chem(), plain({ id: 2 })]), { version: { state: 'published' } });
    await open();
    expect(dialog()).not.toBeNull();
    expect(text(dialog()!.querySelector('.fa-hint'))).toBe('Exact match: capital letters count, spaces do not.');
    const help = document.getElementById(field('Correct answer').getAttribute('aria-describedby')!)!;
    expect([...help.querySelectorAll('p')].map((p) => p.textContent)).toEqual([CHEM_EX, CHEM_NOTE]);
    expect(dialog()!.querySelector('.fa-hint')!.nextElementSibling).toBe(help);
    await click(byName(foot(), 'Cancel'));
    byName(cards()[1], 'Edit the answer to question 2')!.click();
    await settle();
    expect(dialog()).toBeNull();
    expect(cards()[1].querySelector('input[aria-label="Answer"]')).not.toBeNull();
  });

  it('a block published while the dialog is open: no kind is sent, and a changed kind is refused', async () => {
    const s = new QuizServer([plain()]);
    const r = await renderQuiz(s);
    await open();
    const publish = async () => {
      const block = { published_at: '2026-12-03T10:00:00Z' };
      r.props.modal.block = block;
      r.props.modal.perms = blockPermissions(r.props.modal.version, block);
      s.published = true;
      await settle();
    };
    dialog()!.querySelector<HTMLInputElement>('input[type="radio"][value="chem"]')!.click();
    await settle();
    await publish();
    await click(byName(foot(), 'Save'));
    expect(text(dialog()!.querySelector('.fa-err'))).toBe('The block is published now, so the kind of answer cannot change.');
    expect(writes(s)).toEqual([]);
    dialog()!.querySelector<HTMLInputElement>('input[type="radio"][value="plain"]')!.click();
    await settle();
    type(field('Correct answer'), 'ozone');
    await click(byName(foot(), 'Save'));
    expect(text(foot())).toContain(KEY_CONFIRM);
    await click(byName(foot(), 'Change key'));
    expect(writes(s)).toEqual([{ correct_text: 'ozone' }]);
    expect(dialog()).toBeNull();
  });

  it('a typed name stays editable while it grows', async () => {
    await renderQuiz(new QuizServer([maths()]));
    await open();
    await click(byName(dialog()!, 'Add variable'));
    // As long as a formula, the server's limit too.
    expect(field('Name of variable 2').maxLength).toBe(500);
    type(field('Name of variable 2'), 'x');
    await settle();
    expect(dialog()!.querySelectorAll('input[aria-label="Name of x"]').length).toBe(2);
    const added = dialog()!.querySelectorAll<HTMLInputElement>('input[aria-label="Name of x"]')[1]!;
    type(added, 'xy');
    await settle();
    expect(field('Name of xy').value).toBe('xy');
  });

  it('names a blank or repeated variable, and a repeated one can be removed', async () => {
    const s = new QuizServer([maths({ correct_text: 'x+X', formula: F({
      variables: [{ name: 'x', low: 1, high: 10 }, { name: 'X', low: 1, high: 10 }], case_sensitive: true }) })]);
    await renderQuiz(s);
    await open();
    field('Capital letters count').click();
    await settle();
    const seen = vi.fn();
    Element.prototype.scrollIntoView = seen;
    await click(byName(foot(), 'Save'));
    expect(text(dialog()!.querySelector('.fa-err'))).toBe('Two variables are named x.');
    // The message may sit below the fold of the dialog body.
    expect(seen.mock.contexts).toEqual([dialog()!.querySelector('.fa-err')]);
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    await click(byName(dialog()!, 'Remove X'));
    await click(byName(dialog()!, 'Add variable'));
    await click(byName(foot(), 'Save'));
    expect(text(dialog()!.querySelector('.fa-err'))).toBe('Name variable 2, or remove it.');
    expect(writes(s)).toEqual([]);
  });

  it('a maths answer keeps spaces the formula grammar does not know, so the server sees what the preview saw', async () => {
    const s = new QuizServer([maths()]);
    await renderQuiz(s);
    await open();
    type(field('Correct answer'), ' \u2003x ');
    await click(byName(foot(), 'Save'));
    expect(writes(s).map((b) => (b as { correct_text: string }).correct_text)).toEqual(['\u2003x']);
  });
});
