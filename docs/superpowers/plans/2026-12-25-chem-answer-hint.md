# Chemistry answer hint Implementation Plan

**Goal:** Show a typed example and the chemistry notation under chemistry answer fields, for students and teachers.

**Spec:** docs/superpowers/specs/2026-12-25-chem-answer-hint-design.md

## Task 1: Shared text and component

- `frontend/src/lib/quizFormat.ts`: `CHEM_EXAMPLE`, `CHEM_NOTATION`, `CHEM_STUDENT_MATCH` with the spec's exact text.
- `frontend/src/components/formula/ChemHelp.svelte`: props `id: string`, `student = false`; a gray `<p>` per line,
  the example in `<code>`.

## Task 2: Student field

- Test first (`src/tests/TextQuestion.svelte.test.ts`): a chem question shows the three lines and the input's
  `aria-describedby` names the help; a math or plain question shows none; a disabled (submitted) one shows none.
- `TextQuestion.svelte`: render `ChemHelp student` under the preview when `kind === 'chem' && !disabled`;
  `aria-describedby` joins the help id and the message id when invalid.

## Task 3: Teacher dialogs

- Tests first (`FormulaAnswerModal.svelte.test.ts`, `QuizStructure.svelte.test.ts`): chem shows the example and
  the notation under the "Exact match…" line, without the student line; the answer field's `aria-describedby`
  names it; maths shows none.
- `FormulaAnswerModal.svelte`, `NewQuestionModal.svelte`: render `ChemHelp` after the hint for chem.

## Finish

`npm test` (exit 0, no Unhandled), `npm run check` (0 errors), the gate ALL PASS, a real-app pass with
screenshots at desktop and 400px, CHANGELOG under Unreleased, one Opus review, one commit.
