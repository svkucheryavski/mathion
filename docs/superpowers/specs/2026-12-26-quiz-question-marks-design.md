# Quiz: a mark on each question after every attempt

Date: 2026-12-26. Status: approved by the owner 2026-12-26. Reviewed by an Opus builder check, Fable
and six Codex rounds (the last found no Critical or Important issues); their findings are folded in.

## Why

A student who scores below full marks sees only the total (`Score: 3 / 5`). They cannot tell
which questions were wrong, so they cannot go back to the right part of the video, and
**Try again** makes them answer the whole quiz from scratch. Showing which questions are
wrong lets them rewatch what they missed and fix only those questions.

## What the student sees (owner decisions)

1. **A mark on each question after every attempt:** Correct, Partly correct or Incorrect.
   The mark judges the question as a whole. It does not say which option or which part
   is wrong, and it shows no correct answer. Correct answers and explanations still
   appear only after the last attempt.
2. **Try again keeps every answer.** The marks stay next to the questions, so the
   student changes only what is marked and submits again.
3. **Submit stays off until at least one answer differs from the last attempt**, with
   the line "Change at least one answer first." No attempt is spent on the same answers.
   The server refuses such an attempt too, so a second tab or a resent request cannot
   spend one either. Exception (owner, after the final review): when an author has fixed
   an answer key and the same answers would now earn another grade, Submit is on and the
   server counts them. The refusal of a stale attempt reads "This quiz has a newer result
   than this page showed. It is shown now." (owner, after the final review).
4. **Finish quiz.** Next to Try again, a "Finish quiz" button lets a student who is done
   (full marks, or giving up) end the quiz without changing an answer. After a confirm
   ("You won't be able to try again"), it ends the remaining attempts, keeps the score
   and shows the correct answers and explanations, exactly as after the last attempt.
5. **The marks are saved with the attempt** (approach 1 below), so a reloaded or
   reopened quiz shows the same marks.

Sketch after attempt 1 of 3:

```
Question 1 of 3   ✓ Correct
Question 2 of 3   ✗ Incorrect
Question 3 of 3   ◐ Partly correct
Score: 2 / 4      Attempt 1 of 3    [Try again]  [Finish quiz]
Your answers are kept. Change the ones marked incorrect or partly correct.
```

(Question 3 is a multiple-choice question with 2 correct options, so the quiz is out of 4.)

## Rules for the mark

- **Correct:** the question scored full marks. **Incorrect:** it scored 0.
  **Partly correct:** anything in between. Only multiple-choice and drag-and-drop
  questions can be partly correct.
- The mark follows the points, so it always agrees with the score. On a multiple-choice
  question a wrong tick cancels a right one; a student who ticks one right and one wrong
  option scores 0 and sees "Incorrect".
- A question worth 0 points (for example, a multiple-choice question with no option
  ticked as correct) gets no mark.
- **A mark shows only while the question's answer equals the answer submitted in that
  attempt.** Change it and the mark goes; change it back and the mark returns. This
  holds after leaving the quiz and coming back, and after a draft is restored.
- The marks, the score and the answers on screen always come from the same attempt.
- Each mark has an icon and a word, so it never relies on colour alone, and the word
  is read out by screen readers.

### Guessing

A mark tells the student whether their one pick on a single-choice question was right.
With several attempts they can rule options out one by one, and on a two-option question
an "Incorrect" gives the answer away. The owner weighed this and chose marks on every
question anyway.

The same works on other types. Ticking only option A on a multiple-choice question shows
whether A is right ("Partly correct" or "Incorrect"), and one item placed on a
drag-and-drop board shows whether that placement is right. A student can test one
option per question on each attempt. The owner accepted this too (2026-12-26).

## My calls (please check)

- **The marks also appear after the last attempt**, next to the correct answers. Today
  numeric and text questions show the correct answer there but never say whether the
  student's answer matched; the mark fills that gap.
- **The past-run view shows the marks too**, with attempts left or used up.
- **Marks are hidden whenever the saved answers are hidden.** Today a student
  retaking a course in a new run does not see the answers from the earlier run until
  the new run ends. The marks follow the same rule.
- **A mark is the grade the student got, like the score.** If an author corrects an
  answer after students have taken the quiz, old marks and scores are not re-graded, so
  a mark can disagree with the corrected answer shown after the last attempt. The score
  already behaves this way today; this case is rare and accepted.
- **"Back to my result" after Try again.** A student who presses Try again and then
  changes their mind can go back to the last result (and its Finish quiz button). If
  they have changed answers, a confirm asks before those changes are dropped.
- **Finish quiz sets the attempt count to the maximum.** Nothing else records that the
  student finished early; teacher dashboards show only the score, so nothing there
  changes. The button needs at least one attempt, since it sits on the result card.
- **Attempts made before this update have no marks.** The student sees marks again
  after their next attempt.
- **The hint** ("Your answers are kept. Change the ones marked incorrect or partly
  correct.") shows under the result when Try again is offered. When no question is
  marked incorrect or partly correct, it shortens to "Your answers are kept."
- **Teacher dashboards do not change.**

## Approaches considered

1. **Save the marks with the attempt (chosen).** The submit step already checks each
   question on its own before adding up the score. It keeps those per-question results
   and stores them next to the saved answers and score. The marks always match the
   score the student was given.
2. **Check the saved answers again each time the quiz opens.** No database change, and
   old attempts get marks too. Rejected: an author can still change a correct answer
   or an option's "correct" tick after publishing, so the marks could disagree with the
   saved score.
3. **Work the marks out in the browser.** Not possible: the browser never receives the
   correct answers before the last attempt.

## How it is built

**Server**

- One helper checks a quiz and returns each question's result plus the score as their
  sum. Submit, Live preview's check and the website demo seed all use it, so marks and
  score cannot drift apart.
- One new nullable JSON column on `UserItemState` holds the marks: question id → one of
  `correct`, `partial`, `incorrect`. Submit writes it in the same update as the answers
  and score. One migration, no backfill.
- **Only the three words leave the server**, never per-question points: points such as
  `3 / 4` would say how many options are right, which the mark keeps back.
- **Submit and Finish name the attempt they follow.** Each request carries the attempt
  count the student saw and the run. The server acts only if the stored count still
  matches, in the same locked update that raises the count; otherwise it refuses with
  a distinct "quiz changed" answer. This stops a second tab, a resent request or a late
  copy from spending an attempt or finishing on a result the student did not see.
  The count is optional on submit, so a page opened before the update keeps working
  (it gets today's check, plus the same-answers refusal); the new page always sends it.
- Submit also refuses an attempt whose answers equal the last attempt's (the same
  comparison the screen uses).
- A new finish endpoint ends the attempts (count set to the maximum) for an enrolled
  student with at least one attempt, under the same access checks and enrolment lock
  as submit. A past run cannot be finished. Its reply carries the full saved result
  (answers, score, marks, count), and the store takes it before the reveal opens.
- The marks are added to: the submit response, Live preview's check response, the
  course state entry (under the same hiding rule as `last_answers`) and the reveal
  response.
- The website demo seed writes marks with its answers. The dashboard smoke seed sets
  or clears answers, score, marks and attempt count together, on first run and rerun.

**Student screens**

- `QuizItem`, `QuestionList` and the question components show the marks.
- Try again copies the answers on screen (including a reloaded stored result) into the
  new attempt. It keeps only answers that still fit the quiz (questions, options and
  zones that still exist), drops the rest, and does not create a draft until the
  student changes something. A draft saved from a new attempt still wins, as today.
- **One comparison rule** decides "same as the last attempt" for the marks, for
  Submit and for the draft: choice picks compare as sets of option ids, text and
  numbers as the exact string sent, drag-and-drop boards by their placements whatever
  their order. A malformed choice answer with a repeated option id never equals a clean
  one, since the two are graded differently. When every answer matches the last attempt again, the draft is cleared.
- Submit is off until an answer differs from the last attempt.
- **The newest confirmed attempt wins.** The result card, the answers Try again copies,
  the marks and the comparison all come from the newest attempt the store has, not
  from an older reply the quiz still holds.
- Answers copied by Try again count as untouched, so a draft recovered after a failed
  submit still replaces them, and they are refreshed when a newer attempt arrives.
  Answers the student has edited are kept: the draft records which questions were
  edited and the attempt it started from, and on restore only those questions override
  the newest attempt's answers. An answer the student emptied on purpose counts as an
  edit and stays empty.
- **On a "quiz changed" refusal** (and on "max attempts reached"), the quiz reloads the
  item's saved result from the server and shows it, with its marks. A draft that equals
  that result is cleared; one with newer edits is kept. The store never keeps an older
  result under a newer count. Once a quiz is known to be used up (finished, or the
  last attempt made, in this tab or another), its draft is discarded, whichever item is
  open.
- "Back to my result" also clears formula errors the server reported for the
  discarded answers.
- On the last attempt the result card shows the submit marks at once; when the student
  opens the correct answers, the reveal's marks take over. If the reveal fails, the
  submit marks stay.
- Finish quiz asks for a confirm on the result card, then calls the finish endpoint
  and shows the reveal.
- Focus after Try again goes to the first question, also when a drag-and-drop board
  is already full.
- The hint is read out with the Try again button.
- A used-up or finished quiz shows its saved answers, score and marks while the
  correct answers load, and keeps showing them if loading fails.
- After the last attempt the marks come from the reveal response; the past-run view
  reads them from its course state entry.
- The local course state (`recordQuizAttempt`, both `blankEntry` copies) carries the
  marks with the answers and score. The new field is required in the type, so every
  place that builds an entry has to set it.

**Live preview**

- Preview's check keeps its own request shape (answers only, no attempt count or run),
  since preview has no saved attempts on the server.
- Preview saves the marks in its session state with the answers and score.
- When preview reloads it already re-checks the saved answers against the current
  quiz; it now replaces the marks at the same time as the score.
- Preview's reveal and submit results are built in the browser and take the marks from
  the saved entry.
- Preview keeps a check that is still running apart from a used-up quiz, so a refused
  second submit cannot reveal the previous attempt's answers as the final ones.
- Preview allows one check at a time per quiz and person, also across leaving the quiz
  and coming back.
- Finish quiz in preview ends the attempts in the saved session state. It is off while
  a check is still running, also after leaving the quiz and coming back, and a late
  check never overwrites a finished result. A quiz that was used up stays used up when
  the author changes the attempts limit and preview reloads (its count becomes the new
  limit).

**Tests, website and notes**

- Existing tests that expect empty answers after Try again, or that submit the same
  answers several times, exact response shapes, or
  pinned quiz markup are updated; the checks that no answer key leaks before the last
  attempt stay.
- The website's learning page text and quiz screenshot, and its index and authoring
  pages where they describe quiz feedback, are updated.
- A CHANGELOG entry under Unreleased.

## Not in scope

- Telling the student which options or parts are wrong (rejected: it turns retries
  into elimination).
- A setting to turn the marks off (rejected for now: one rule for every course).
- Changing the number of attempts, the scoring, or what the teacher sees.

## Left to the builder

- The column and field names.
- Icon artwork and spacing, following the existing reveal marks in the choice
  questions.
- The exact place of the "Change at least one answer first" line.
