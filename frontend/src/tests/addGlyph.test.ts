import { it, expect } from 'vitest';
import versionEdit from '../pages/editor/VersionEditPage.svelte?raw';
import versions from '../pages/editor/VersionsPage.svelte?raw';
import block from '../components/editor/BlockAccordion.svelte?raw';
import sequence from '../components/editor/SequenceAccordion.svelte?raw';
import quizBody from '../components/editor/quiz/QuizBody.svelte?raw';
import choices from '../components/editor/quiz/ChoiceAnswers.svelte?raw';
import card from '../components/editor/quiz/QuestionCard.svelte?raw';
import assets from '../components/runs/RunAssetsTab.svelte?raw';
import board from '../components/editor/quiz/board/BoardAnswers.svelte?raw';

// The "+" is drawn, not read: a screen reader hears "Add block", not "plus Add block".
// A text add button underlines its words only, so the "+" sits outside the label span.
it.each([
  ['VersionEditPage', 'Add block', versionEdit],
  ['VersionsPage', 'Add version', versions],
  ['BlockAccordion', 'Add sequence', block],
  ['SequenceAccordion', 'Add item', sequence],
  ['ChoiceAnswers', 'Add answer', choices],
  ['QuestionCard', 'Add explanation', card],
  ['BoardAnswers', 'Add zone', board],
  ['BoardAnswers', 'Add item', board],
])('%s hides the "+" of "%s" and underlines its words', (_name, label, src) => {
  const marker = `<span aria-hidden="true">+</span> <span class="text-action-label">${label}</span>`;
  expect(src).toContain(marker);
  expect(src).not.toMatch(new RegExp(`>\\+ ${label}<`));
  // The button itself is not underlined, or the "+" would be too.
  const head = src.slice(0, src.indexOf(marker));
  const opens = [...head.matchAll(/<(button|Button)\s/g)];
  const tag = head.slice(opens[opens.length - 1].index);
  expect(tag).not.toContain('text-action');
  expect(tag).not.toContain('variant="ghost"');
});

// Boxed buttons keep the plain form.
it.each([
  ['QuizBody', 'Add question', quizBody],
  ['RunAssetsTab', 'Upload', assets],
])('%s hides the "+" of "%s"', (_name, label, src) => {
  expect(src).toContain(`<span aria-hidden="true">+</span> ${label}<`);
  expect(src).not.toMatch(new RegExp(`>\\+ ${label}<`));
});
