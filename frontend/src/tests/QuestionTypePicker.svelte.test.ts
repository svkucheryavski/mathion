import { it, expect, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';
import QuestionTypePicker from '../components/editor/QuestionTypePicker.svelte';
import type { QuestionType } from '../lib/quizAuthoring';

let cleanup: (() => void) | null = null;
afterEach(() => { cleanup?.(); cleanup = null; document.body.innerHTML = ''; });

it('offers five type radios and binds the selection', () => {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const props: { value: QuestionType } =
    $state({ value: 'single_choice' });
  const cmp = mount(QuestionTypePicker, { target, props });
  cleanup = () => unmount(cmp);
  expect(target.querySelectorAll('input[name="question-type"]')).toHaveLength(5);
  (target.querySelector('input[value="numeric_answer"]') as HTMLInputElement).click();
  flushSync();
  expect(props.value).toBe('numeric_answer');
});

it('renders 5a-style cards: the 5d chip names, the selected card marked, no glyphs', () => {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const props: { value: QuestionType; disabled?: boolean } =
    $state({ value: 'numeric_answer' });
  const cmp = mount(QuestionTypePicker, { target, props });
  cleanup = () => unmount(cmp);
  const labels = [...target.querySelectorAll('label')];
  expect(labels.map((l) => l.textContent!.trim())).toEqual(['Single choice', 'Multiple choice', 'Number', 'Text', 'Drag and drop']);
  expect(labels.map((l) => l.classList.contains('selected'))).toEqual([false, false, true, false, false]);
  expect(target.querySelector('.glyph')).toBeNull();
  props.disabled = true;
  flushSync();
  expect([...target.querySelectorAll('input')].every((i) => i.disabled)).toBe(true);
});

it('offers drag and drop as the fifth type', () => {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const props: { value: QuestionType } = $state({ value: 'single_choice' });
  const cmp = mount(QuestionTypePicker, { target, props });
  cleanup = () => unmount(cmp);
  const radios = [...target.querySelectorAll<HTMLInputElement>('input[name="question-type"]')];
  expect(radios.at(-1)!.closest('label')!.textContent!.trim()).toBe('Drag and drop');
  radios.at(-1)!.click();
  flushSync();
  expect(props.value).toBe('drag_and_drop');
});
