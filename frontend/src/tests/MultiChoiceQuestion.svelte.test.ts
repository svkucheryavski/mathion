import { describe, it, expect, afterEach } from 'vitest';
import { fakeWideAndFraction, realSizes, stopAttrs } from './support/fakeSizes';
import { mount, unmount, flushSync } from 'svelte';
import MultiChoice from '../components/items/quiz/MultiChoiceQuestion.svelte';
import type { MultipleChoiceQuestion } from '../lib/types';

const CORRECT = [21, 23];

function question(): MultipleChoiceQuestion {
  return {
    id: 2,
    order: 1,
    type: 'multiple_choice',
    text_md: '',
    text_html: '<p>Which of these are even?</p>',
    options: [
      { id: 21, text: 'Two', text_html: 'Two' },
      { id: 22, text: 'Three', text_html: 'Three' },
      { id: 23, text: 'Six', text_html: 'Six' },
      { id: 24, text: 'Nine', text_html: 'Nine' },
    ],
  };
}

type Props = {
  question: MultipleChoiceQuestion;
  value: number[] | string | undefined;
  onanswer: (ans: number[]) => void;
  disabled: boolean;
  correctOptionIds: number[] | null;
};

let host: HTMLDivElement;
let component: ReturnType<typeof mount> | null = null;
let props: Props;

/** Mount with QuizItem's real contract: `onanswer` feeds the value back in. */
function render(over: Partial<Props> = {}): HTMLDivElement {
  host = document.createElement('div');
  document.body.appendChild(host);
  const reactive = $state<Props>({
    question: question(),
    value: undefined,
    onanswer: (ans: number[]) => { props.value = ans; },
    disabled: false,
    correctOptionIds: null,
    ...over,
  });
  props = reactive;
  component = mount(MultiChoice, { target: host, props: reactive });
  flushSync();
  return host;
}

afterEach(() => {
  if (component) { unmount(component); component = null; }
  if (host?.parentNode) host.parentNode.removeChild(host);
});

const REVEAL = ['reveal-correct', 'reveal-wrong', 'reveal-missed', 'reveal-neutral'];

function rows(): HTMLLabelElement[] {
  return [...host.querySelectorAll<HTMLLabelElement>('label.opt')];
}
function revealOf(row: Element): string[] {
  return REVEAL.filter((c) => row.classList.contains(c));
}
/**
 * Constraint 3: every decorative glyph is an `aria-hidden` 16-unit SVG painted
 * with `currentColor`. Presence alone is not enough — the SVGs are `fill="none"`,
 * so a missing stroke leaves an invisible glyph, and the DRAWING lives entirely
 * in the children: delete the tick's `<polyline>` and the SVG renders nothing,
 * delete one of the cross's two `<line>`s and the × becomes a slash.
 */
function expectGlyphChrome(svg: Element | null, size: string): void {
  expect(svg).not.toBeNull();
  expect(svg!.getAttribute('aria-hidden')).toBe('true');
  expect(svg!.getAttribute('viewBox')).toBe('0 0 16 16');
  expect(svg!.getAttribute('fill')).toBe('none');
  expect(svg!.getAttribute('stroke')).toBe('currentColor');
  expect(svg!.getAttribute('stroke-width')).toBe('1.9');
  expect(svg!.getAttribute('stroke-linecap')).toBe('round');
  expect(svg!.getAttribute('stroke-linejoin')).toBe('round');
  expect(svg!.getAttribute('width')).toBe(size);
  expect(svg!.getAttribute('height')).toBe(size);
}
function expectTick(svg: Element | null, size = '13'): void {
  expectGlyphChrome(svg, size);
  expect([...svg!.querySelectorAll('polyline')].map((p) => p.getAttribute('points')))
    .toEqual(['3,8.6 6.4,12 13,4.6']);
}
function expectCross(svg: Element | null): void {
  expectGlyphChrome(svg, '13');
  expect([...svg!.querySelectorAll('line')].map(
    (l) => ['x1', 'y1', 'x2', 'y2'].map((a) => l.getAttribute(a)).join(',')))
    .toEqual(['4.2,4.2,11.8,11.8', '11.8,4.2,4.2,11.8']);
}

/** Indices whose NATIVE input reports checked — the drawn .ctl is decoration. */
function checkedOf(): number[] {
  return rows().flatMap((r, i) =>
    r.querySelector<HTMLInputElement>('input')!.checked ? [i] : []);
}
function toggle(index: number): void {
  rows()[index].querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
  flushSync();
}

describe('MultiChoiceQuestion structure (T2)', () => {
  it('shows typeset option html inside one opt-text span', () => {
    const host = render({ question: { ...question(), options: [{ id: 1, text: '$x$', text_html: 'a <math><mi>x</mi></math> b' }] } });
    const span = host.querySelector('.opt .opt-text')!;
    expect(span.innerHTML).toContain('<math>');
    expect(span.textContent).toBe('a x b');          // spaces kept around the formula
  });
  it('Polish 2: the prompt is compact prose; an external link opens in a new tab, a Mathion page link stays', () => {
    render({ question: { ...question(), text_html: `<p><a href="https://example.org/x">ext</a> <a href="${location.origin}/courses/x">page</a></p>` } });
    const text = host.querySelector('.text')!;
    expect(text.classList.contains('prose')).toBe(true);
    expect(text.classList.contains('compact')).toBe(true);
    expect(text.querySelector('a[href="https://example.org/x"]')!.getAttribute('target')).toBe('_blank');
    expect(text.querySelector('a[href="https://example.org/x"]')!.hasAttribute('data-new-tab')).toBe(true);
    expect(text.querySelector('a[href="https://example.org/x"]')!.textContent).toBe('ext');
    expect(text.querySelector(`a[href="${location.origin}/courses/x"]`)!.hasAttribute('target')).toBe(false);
  });

  it('wraps the option rows in .opts, each a label.opt with a native input + drawn .ctl', () => {
    render();

    const opts = host.querySelector('.opts');
    expect(opts).not.toBeNull();
    expect(rows().length).toBe(4);
    // The prompt is the fieldset's accessible name and each row's text is its
    // control's accessible name — both render, neither is asserted elsewhere.
    expect(host.querySelector('legend .text')!.innerHTML).toBe('<p>Which of these are even?</p>');
    expect(rows().map((r) => r.textContent!.trim())).toEqual(['Two', 'Three', 'Six', 'Nine']);
    rows().forEach((row) => {
      expect(row.parentElement).toBe(opts);
      expect(row.querySelector('input[type="checkbox"]')).not.toBeNull();
      expect(row.querySelector('span.ctl')).not.toBeNull();
    });
  });

  it('marks each ticked row .selected and renders its check SVG only when chosen', () => {
    render();

    expect(host.querySelector('.ctl svg.check')).toBeNull();
    expect(checkedOf()).toEqual([]);

    toggle(0);
    toggle(2);

    expect(rows()[0].classList.contains('selected')).toBe(true);
    expect(rows()[2].classList.contains('selected')).toBe(true);
    expect(rows()[1].classList.contains('selected')).toBe(false);
    expectTick(rows()[0].querySelector('.ctl svg.check'), '11');
    expect(rows()[1].querySelector('.ctl svg.check')).toBeNull();
    expect(host.querySelectorAll('.ctl svg.check').length).toBe(2);
    // The painted row is decoration; `checked` is what AT and the form read.
    expect(checkedOf()).toEqual([0, 2]);

    // Untick returns the row to unselected and removes its glyph.
    toggle(0);
    expect(rows()[0].classList.contains('selected')).toBe(false);
    expect(rows()[0].querySelector('.ctl svg.check')).toBeNull();
    expect(checkedOf()).toEqual([2]);
  });
});

describe('MultiChoiceQuestion pre-reveal (T2)', () => {
  it('fires no reveal class before submit, even after picks', () => {
    render();
    toggle(0);
    toggle(1);

    rows().forEach((row) => {
      expect(revealOf(row)).toEqual([]);
      // The inverse of the locked test: an answerable row must stay answerable.
      expect(row.classList.contains('locked')).toBe(false);
      expect(row.querySelector<HTMLInputElement>('input')!.disabled).toBe(false);
    });
    expect(host.querySelector('.mark')).toBeNull();
    expect(host.querySelector('.sr-only')).toBeNull();
  });

  it('recedes as .locked when disabled before the reveal, with no reveal class', () => {
    render({ value: [21], disabled: true });

    rows().forEach((row) => {
      expect(row.classList.contains('locked')).toBe(true);
      expect(revealOf(row)).toEqual([]);
      // `disabled` on the native input is the ONLY thing making the row inert:
      // the recede paints `cursor:default` but cannot stop a click.
      expect(row.querySelector<HTMLInputElement>('input')!.disabled).toBe(true);
    });
    expect(rows()[0].classList.contains('selected')).toBe(true);
    expect(checkedOf()).toEqual([0]);
  });
});

describe('MultiChoiceQuestion reveal (D2, T2)', () => {
  // Correct = {21, 23}; the student picked {21, 22} — one right, one wrong, one
  // missed, one untouched: all four reveal classes on a single screen.
  const partial = { value: [21, 22], disabled: true, correctOptionIds: CORRECT };

  it('partitions a partial answer across all four reveal classes', () => {
    render(partial);

    expect(revealOf(rows()[0])).toEqual(['reveal-correct']);
    expect(revealOf(rows()[1])).toEqual(['reveal-wrong']);
    expect(revealOf(rows()[2])).toEqual(['reveal-missed']);
    expect(revealOf(rows()[3])).toEqual(['reveal-neutral']);
    rows().forEach((row) => expect(row.classList.contains('locked')).toBe(false));
    // A revealed row must stay inert — a click would mutate the answer map
    // underneath the reveal.
    rows().forEach((row) => expect(row.querySelector<HTMLInputElement>('input')!.disabled).toBe(true));
    // A revealed row still reports the student's own picks to AT.
    expect(checkedOf()).toEqual([0, 1]);
  });

  it('labels each evaluative row for assistive tech and leaves neutral unmarked', () => {
    render(partial);

    expect(rows()[0].querySelector('.sr-only')?.textContent).toBe('Correct answer — you chose this');
    expect(rows()[1].querySelector('.sr-only')?.textContent).toBe('Your answer — incorrect');
    expect(rows()[2].querySelector('.sr-only')?.textContent).toBe('Correct answer — you missed this');

    expectTick(rows()[0].querySelector('svg.mark'));    // reveal-correct
    expectCross(rows()[1].querySelector('svg.mark'));   // reveal-wrong
    expectTick(rows()[2].querySelector('svg.mark'));    // reveal-missed
    expect(rows()[3].querySelector('svg.mark')).toBeNull();
    expect(rows()[3].querySelector('.sr-only')).toBeNull();
  });

  it('keeps the selection glyph on a chosen reveal row', () => {
    render(partial);

    // The .ctl mark reports the student's SELECTION, the flush-right mark
    // reports CORRECTNESS — a chosen-correct row deliberately shows both.
    expectTick(rows()[0].querySelector('.ctl svg.check'), '11');
    expectTick(rows()[1].querySelector('.ctl svg.check'), '11');
    expect(rows()[2].querySelector('.ctl svg.check')).toBeNull();
    expect(rows()[3].querySelector('.ctl svg.check')).toBeNull();
  });

  it('still shows a correct answer the student answered nothing for', () => {
    render({ value: undefined, disabled: true, correctOptionIds: CORRECT });

    expect(revealOf(rows()[0])).toEqual(['reveal-correct']);
    expect(revealOf(rows()[2])).toEqual(['reveal-correct']);
    expect(rows()[0].querySelector('.sr-only')?.textContent).toBe('Correct answer');
    expect(revealOf(rows()[1])).toEqual(['reveal-neutral']);
    expect(revealOf(rows()[3])).toEqual(['reveal-neutral']);
  });

  it('a wide answer text is a bare Tab stop (the checkbox keeps its name); a short one or a fraction is not', () => {
    fakeWideAndFraction();
    try {
      const q = question();
      q.options = [{ id: 21, text: 'Two', text_html: 'Two' }, { id: 22, text: 'a long one', text_html: 'a long one' }, { id: 23, text: 'a frac', text_html: 'a frac' }];
      render({ question: q });
      expect(rows().map((r) => stopAttrs(r.querySelector('.opt-text')))).toEqual([
        [null, null, null], ['0', null, null], [null, null, null],
      ]);
    } finally {
      realSizes();
    }
  });

  it('clicking a wide answer text still ticks the answer, once', () => {
    fakeWideAndFraction();
    try {
      const q = question();
      q.options = [{ id: 11, text: 'Four', text_html: 'Four' }, { id: 12, text: 'a long one', text_html: 'a long one' }];
      render({ question: q });
      const text = (n: number) => host.querySelectorAll<HTMLElement>('.opt-text')[n]!;
      text(0).click();
      flushSync();
      expect(props.value).toEqual([11]);
      text(1).click();
      flushSync();
      expect(props.value).toEqual([11, 12]);
      text(1).click();
      flushSync();
      expect(props.value).toEqual([11]);
    } finally {
      realSizes();
    }
  });
});
