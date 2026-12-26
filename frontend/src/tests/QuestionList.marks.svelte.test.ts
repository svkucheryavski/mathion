import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import QuestionList from '../components/items/quiz/QuestionList.svelte';
import type { Marks, Question } from '../lib/types';

const question = (id: number): Question => ({
  id, order: id, type: 'single_choice', text_md: '', text_html: `<p>Prompt ${id}</p>`,
  options: [{ id: id * 10 + 1, text: 'First', text_html: 'First' }, { id: id * 10 + 2, text: 'Second', text_html: 'Second' }],
});
const questions = [question(1), question(2), question(3)];

let target: HTMLDivElement;
let component: ReturnType<typeof mount> | null = null;

function show(marks?: Marks | null): void {
  const props = { questions, valueFor: () => undefined, onanswer: () => {}, disabled: true, revealById: null };
  component = mount(QuestionList, { target, props: marks === undefined ? props : { ...props, marks } });
  flushSync();
}
const shown = () => [...target.querySelectorAll('.q-mark')];

beforeEach(() => { target = document.createElement('div'); document.body.appendChild(target); });
afterEach(() => { if (component) unmount(component); component = null; target.remove(); });

describe('QuestionList marks', () => {
  it('marks shown by question', () => {
    show({ '1': 'correct', '2': 'incorrect', '3': 'partial' });
    expect(shown().map((m) => m.textContent!.trim())).toEqual(['Correct', 'Incorrect', 'Partly correct']);
    expect(shown().map((m) => m.className.split(' ').filter((c) => c !== 'q-mark' && !c.startsWith('svelte-'))))
      .toEqual([['correct'], ['incorrect'], ['partial']]);
    for (const m of shown()) expect(m.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(shown().map((m) => [...m.querySelector('svg')!.children].map((c) => c.tagName.toLowerCase())))
      .toEqual([['polyline'], ['line', 'line'], ['circle', 'path']]);
    // Each mark follows its question's counter.
    expect(shown().map((m) => m.previousElementSibling?.classList.contains('q-counter'))).toEqual([true, true, true]);
  });

  it('a question without a mark shows none', () => {
    show({ '2': 'correct' });
    const blocks = [...target.querySelectorAll('.q-block')];
    expect(blocks.map((b) => b.querySelector('.q-mark')?.textContent?.trim() ?? null)).toEqual([null, 'Correct', null]);
  });

  it('no marks prop → no .q-mark', () => {
    show();
    expect(shown()).toEqual([]);
  });

  it('null marks → no .q-mark', () => {
    show(null);
    expect(shown()).toEqual([]);
  });
});
