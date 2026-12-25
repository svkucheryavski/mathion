import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Text from '../components/items/quiz/TextQuestion.svelte';
import QuizItem from '../components/items/QuizItem.svelte';
import { api, ApiError } from '../lib/api';
import { __test__setSlots } from '../stores/currentCourse.svelte';
import { clearAllDrafts } from '../stores/quizDrafts.svelte';
import { clearToasts, toasts } from '../stores/toasts.svelte';
import type { QuizItem as QuizItemType, TextQuestion } from '../lib/types';
import { settle } from './support/settle';

const maths = (id = 7): TextQuestion => ({
  id, order: 1, type: 'text_answer', text_md: '', text_html: '<p>Area?</p>', text_kind: 'math',
  formula: { names: ['x'], case_sensitive: false },
});
const chem = (id = 8): TextQuestion => ({ id, order: 2, type: 'text_answer', text_md: '', text_html: '<p>Water?</p>', text_kind: 'chem' });
const plain = (id = 9): TextQuestion => ({ id, order: 3, type: 'text_answer', text_md: '', text_html: '<p>Name?</p>', text_kind: 'plain' });

let host: HTMLDivElement;
let app: ReturnType<typeof mount> | null = null;

function field(): HTMLInputElement {
  return host.querySelector('input')!;
}

function type(el: HTMLInputElement, value: string): void {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}

function text(over: Record<string, unknown>) {
  host = document.createElement('div');
  document.body.appendChild(host);
  const props = $state<Record<string, unknown>>({ question: maths(), value: undefined, disabled: false, correctValue: null, ...over });
  props.onanswer = (a: string) => { props.value = a; };
  app = mount(Text, { target: host, props: props as never });
  flushSync();
  return props;
}

afterEach(() => {
  if (app) unmount(app);
  app = null;
  host?.remove();
  __test__setSlots(null);
  clearAllDrafts();
  clearToasts();
  vi.restoreAllMocks();
});

describe('a formula text field', () => {
  it('turns off phone help, draws the formula and flags an unreadable one', () => {
    text({});
    const f = field();
    expect([f.maxLength, f.getAttribute('autocapitalize'), f.getAttribute('autocorrect'), f.getAttribute('spellcheck')])
      .toEqual([500, 'off', 'off', 'false']);
    type(f, 'x^2');
    expect(host.querySelector('.formula-box math msup')).not.toBeNull();
    expect(f.getAttribute('aria-invalid')).toBeNull();
    type(f, '2x');
    expect(f.getAttribute('aria-invalid')).toBe('true');
    const id = f.getAttribute('aria-describedby')!;
    expect(document.getElementById(id)?.textContent).toBe('Put * between 2 and x: 2*x.');
  });

  it('shows the message it points to for a no-break space', () => {
    text({});
    type(field(), '\u00a0');
    const id = field().getAttribute('aria-describedby');
    if (id) expect(document.getElementById(id)?.textContent).toBeTruthy();
  });

  it('draws chemistry and never marks it invalid', () => {
    text({ question: chem() });
    type(field(), 'SO4^-2');
    expect(host.querySelector('.formula-box math')).not.toBeNull();
    expect(field().getAttribute('aria-invalid')).toBeNull();
  });

  it('shows how to type chemistry under the field, and the field names it', () => {
    text({ question: chem() });
    const help = document.getElementById(field().getAttribute('aria-describedby')!)!;
    expect([...help.querySelectorAll('p')].map((p) => p.textContent)).toEqual([
      'For example: [Cu(H2O)6]^2+(aq) + 4NH3(aq) <-> [Cu(NH3)4(H2O)2]^2+(aq) + 4H2O(l)',
      'A number after an element is its count (H2O). A charge goes after ^, count first (Fe^3+, e^-). '
        + 'States are (s), (l), (g), (aq). * joins a hydrate (CuSO4*5H2O). -> and <-> are the arrows.',
      'Spaces do not matter, capital letters do.',
    ]);
    expect(help.querySelector('code')?.textContent).toBe('[Cu(H2O)6]^2+(aq) + 4NH3(aq) <-> [Cu(NH3)4(H2O)2]^2+(aq) + 4H2O(l)');
  });

  it('shows no chemistry help once answered, or for maths', () => {
    text({ question: chem(), disabled: true });
    expect(host.querySelector('.chem-help')).toBeNull();
    expect(field().getAttribute('aria-describedby')).toBeNull();
    unmount(app!); app = null; host.remove();
    text({});
    expect(host.querySelector('.chem-help')).toBeNull();
  });

  it('a refused chemistry answer names the refusal first, then the help', () => {
    text({ question: chem(), serverError: 'Question 1: refused.' });
    const ids = field().getAttribute('aria-describedby')!.split(' ');
    expect(ids.map((id) => document.getElementById(id)?.className.split(' ')[0])).toEqual(['server-error', 'chem-help']);
  });

  it('leaves a plain field as it was', () => {
    text({ question: plain() });
    type(field(), 'x^2');
    expect(host.querySelector('.formula-box')).toBeNull();
    expect(field().hasAttribute('autocapitalize')).toBe(false);
  });

  it('draws a stored answer without the unknown-name check (test_stored_answer_after_variable_change)', () => {
    text({ value: 'y+1', disabled: true });
    expect(host.querySelector('.formula-box math')).not.toBeNull();
    expect(field().getAttribute('aria-invalid')).toBeNull();
  });

  it('draws the revealed correct formula', () => {
    text({ value: 'x', disabled: true, correctValue: 'x^2/2' });
    expect(host.querySelector('.correct-line math mfrac')).not.toBeNull();
  });

  it('shows the server refusal at the field', () => {
    text({ value: 'x', serverError: 'Question 1: something the browser missed.' });
    expect(field().getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(field().getAttribute('aria-describedby')!)?.textContent)
      .toBe('Question 1: something the browser missed.');
  });
});

describe('a quiz with a formula question', () => {
  const quiz: QuizItemType = {
    id: 1, sequence_id: 100, title: 'Q', slug: 'q', order: 1, type: 'quiz', questions: [plain(9), maths(7), chem(8)],
  };

  beforeEach(() => {
    __test__setSlots({
      slug: 'a', versionId: 1, runId: null, course: { id: 1, slug: 'a', name: 'A' },
      version: { id: 1, state: 'published', info_html: '', max_quiz_attempts: 3 }, blocks: [],
      state: { version_id: 1, run_id: null, items: {} }, miniProjectsByBlockId: {}, teachers: [],
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    app = mount(QuizItem, { target: host, props: { item: quiz } });
    flushSync();
    type(host.querySelectorAll('input')[2], 'SO4^-2');   // drawn with a hint, which never blocks
  });

  const submit = () => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Submit'))!;

  it('keeps Submit off while question 2 cannot be read', () => {
    const [a, b] = host.querySelectorAll('input');
    type(a, 'cat');
    type(b, '2x');
    expect(submit().disabled).toBe(true);
    expect(submit().title).toBe('Fix the formula in question 2');
    type(b, '2*x');
    expect(submit().disabled).toBe(false);
  });

  it('names the formula before an empty question', () => {
    const [, b] = host.querySelectorAll('input');
    type(b, '2x');
    expect(submit().title).toBe('Fix the formula in question 2');
    type(b, 'x');
    expect(submit().title).toBe('Answer every question first');
  });

  it('keeps Submit off after a refusal until the answer changes', async () => {
    const body = { detail: 'Question 2: cannot be read.', error_code: 'formula_unreadable', question_id: 7 };
    vi.spyOn(api, 'post').mockRejectedValueOnce(new ApiError(422, body.detail, body.error_code, body));
    const [a, b] = host.querySelectorAll('input');
    type(a, 'cat');
    type(b, 'x');
    submit().click();
    await settle();
    expect([submit().disabled, submit().title]).toEqual([true, 'Fix the formula in question 2']);
    type(b, 'x+1');
    expect(submit().disabled).toBe(false);
  });

  it('shows a refusal for a question it cannot place as a toast', async () => {
    const body = { detail: 'Question 1: cannot be read.', error_code: 'formula_unreadable', question_id: 9 };
    vi.spyOn(api, 'post').mockRejectedValueOnce(new ApiError(422, body.detail, body.error_code, body));
    const [a, b] = host.querySelectorAll('input');
    type(a, 'cat');
    type(b, 'x');
    submit().click();
    await settle();
    expect(toasts.list.map((t) => t.message)).toEqual([body.detail]);
    expect(a.getAttribute('aria-invalid')).toBeNull();
  });

  it('shows a formula refusal at its question, not as a toast, and an edit clears it', async () => {
    const body = { detail: 'Question 2: x is not a variable of this question.', error_code: 'formula_unreadable', question_id: 7 };
    vi.spyOn(api, 'post').mockRejectedValueOnce(new ApiError(422, body.detail, body.error_code, body));
    const [a, b] = host.querySelectorAll('input');
    type(a, 'cat');
    type(b, 'x');
    submit().click();
    await settle();
    expect(toasts.list).toEqual([]);
    expect(b.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(b.getAttribute('aria-describedby')!)?.textContent).toBe(body.detail);
    type(b, 'x+1');
    expect(b.getAttribute('aria-invalid')).toBeNull();
  });
});
