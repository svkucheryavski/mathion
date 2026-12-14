---
worth: yes
where: frontend/src/components/editor/quiz/QuestionCard.svelte:51
added: 2026-12-14
---
# A refusal's question can open behind a dialog opened while a question write is in flight

In the quiz editor, a dialog can open while a question's write is still being sent: Edit question, Edit
or Add explanation, another card's ✎ or board dialogs, or "+ Add question". If the server then refuses the
write as changed elsewhere (412), its question ("Delete anyway?", "Keep mine") opens in the card behind
that dialog. The dialog's focus containment then moves focus from its text field to its ×. Nothing is lost:
the question waits and can be answered once the dialog closes. It needs another author's change to land
inside one request's window. Multiple-choice answer writes have had this since before drag and drop; board
item deletes (DnD slice 3, Task 4) and zone deletes (Task 7) too. Found by Codex and Fable in the Task 7
review.

Constraint for the fix: the card's "Edit question" ✎ is the §Focus fallback (`QuizBody.svelte` `fallbackTarget`,
`:not([disabled])`), and `firstUsable` chains refuse it when `aria-disabled` (`askInPlace.svelte.ts` `usable`).
Two local fixes failed: a natively disabled ✎ sent focus to "+ Add question"; an aria-disabled one sent it
to `<body>`. The ✎ must stay usable while its question is busy.

Options seen:
- Guard each dialog opener's `open()` on a write in flight (no `disabled` / `aria-disabled`); a click
  then does nothing for one round trip. `ctx.busyQuestions` covers only the send, not the time the
  question waits, so this alone does not close the race.
- An editor-wide "write in flight or its question waiting" state that every modal opener checks, plus a
  way to show "wait" without leaving `usable()`.

Guards already in place: `frontend/src/tests/BoardAnswers.svelte.test.ts`, 'review t7 r4/r5: focus never
lands on <body> while the question is busy' (6 focus pins). They test multiple choice and the card, so they
would sit better in a QuestionCard or ChoiceAnswers test file once this is designed.
