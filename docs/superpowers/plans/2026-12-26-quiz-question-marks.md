# Quiz Marks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After every quiz attempt each question shows Correct / Partly correct / Incorrect; Try again keeps the answers; Submit needs a change; a Finish quiz button ends the quiz early.

**Architecture:** The server grades each question with one shared helper, stores the per-question marks next to the saved answers and score, and returns only the three words. Submit and a new finish endpoint name the attempt they follow and are refused with `quiz_changed` when it is stale. The student quiz derives everything (result card, kept answers, marks, Submit) from the newest saved attempt.

**Tech Stack:** FastAPI + SQLAlchemy + Alembic on Postgres (`backend/`), Svelte 5 + TypeScript + Vitest (`frontend/`). No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-26-quiz-question-marks-design.md`

## Global Constraints

- No new Python or JS packages; Svelte 5 runes only; component tests use `mount`/`unmount`/`flushSync` from `svelte`.
- Run Python only via `backend/.venv/bin/…`; one pytest run at a time (shared test DB); check `ps` first.
- Never `cd` outside the mathion folder; scratch files go in `.superpowers/sdd/2026-12-26-quiz-marks/`.
- Mark words, exactly: `Correct`, `Partly correct`, `Incorrect`; API values: `correct`, `partial`, `incorrect`.
- Copy, exactly: hint `Your answers are kept. Change the ones marked incorrect or partly correct.` (short form `Your answers are kept.`); Submit line `Change at least one answer first.`; Finish confirm `Finish the quiz? You won't be able to try again.`; buttons `Finish quiz`, `Back to my result`; drop confirm `Drop your changes?` with confirm `Drop`; refusal toast when the newest result could not be loaded `This quiz changed in another tab or window.`
- Only the three words ever leave the server; never per-question points.
- Every mark has an icon and a word; never colour alone.
- Saved answers that are not a dict (old rows: a list or `null`) count as "no saved answers": they never equal sent answers, finish returns `{}`, marks are `null`.
- Code comments: one short plain line.
- Every task ends with the whole relevant suite green: backend `backend/.venv/bin/pytest backend/tests -q`; frontend `cd frontend && npm test && npm run check` and `zsh frontend/scripts/visual-refresh-gate.sh`. Vitest green = exit 0 and no "Errors"/"Unhandled" line.
- Per task: Opus reviewer + Codex (`-c model_reasoning_effort=high`, script in the ledger folder) on the uncommitted diff, fix every Critical/Important, re-review, then commit with a `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` trailer. UI tasks get a real-app pass in agent-browser on the dev servers with a scratch course before their commit.

## Review Focus

1. A student edits Q2, goes to the video, comes back: Q2 keeps the edit with no mark, the other marks stay, Submit is on (Task 6 `remount keeps edits and marks`).
2. Two tabs: tab B submits attempt 2, then tab A (still on attempt 1) submits or finishes: refused with `quiz_changed`, tab A shows attempt 2's result with its marks, and Try again there brings back tab A's own edits (Task 2 `stale attempt refused`, `stale finish refused`; Task 7 `quiz_changed shows the newest result`).
3. A page loaded before the update submits without `attempt`: still works; identical answers are refused (Task 2 `submit without attempt keeps working`).
4. A student finishes with full marks: correct answers and explanations open, score unchanged, no Try again (Task 2 `finish keeps the score`; Task 7 `finish shows the reveal`).
5. A student retaking a course in a new run sees no marks from the earlier run while answers are hidden (Task 1 `marks hidden with answers`).

---

### Task 1: Server marks — grading helper, column, responses, seeds

**Files:**
- Modify: `backend/mathion/quiz.py`, `backend/mathion/models_auth.py:111-115`, `backend/mathion/schemas.py` (`ItemStateResponse`, `QuizSubmitResponse`, `QuizRevealResponse`, `PreviewCheckResponse`; new `PreviewCheckRequest`), `backend/mathion/api/quiz.py` (submit, reveal), `backend/mathion/api/student.py:84-96`, `backend/mathion/api/preview.py` (check only; preview reveal keeps its shape), `backend/scripts/seed_site_demo.py:364-385`, `backend/scripts/seed_teaching_dashboards_smoke.py:130-162,393-432`
- Create: `backend/alembic/versions/d3a7e5c1b9f4_quiz_marks.py`, `backend/tests/test_migration_quiz_marks.py` (pattern of `test_migration_text_kind.py`)
- Test: `backend/tests/test_quiz_service.py`, `test_quiz_api.py`, `test_preview_quiz.py` (check shape at `:75-84`), `test_past_courses.py`, `test_dnd_student.py:78-80` (response whitelist gains `marks`), `test_seed_site_demo.py:134-139`, `test_seed_teaching_dashboards_smoke.py` (new; no test covers that seed today), `test_student.py:357-384` (legacy list answers)

**Interfaces:**
- Produces (in `mathion/quiz.py`):
  - `Mark = Literal["correct", "partial", "incorrect"]`
  - `mark_of(points: int, out_of: int) -> Mark | None` — `None` when `out_of == 0`; `correct` when equal; `incorrect` when `points == 0`; else `partial`.
  - `class QuizGrade(NamedTuple): score_correct: int; score_total: int; marks: dict[str, Mark]` — keys are question ids as strings; a 0-point question has no key.
  - `grade_quiz(questions: Sequence[Question], answers: dict[str, Any]) -> QuizGrade` — `evaluate_question` per question with option ids from `q.options`; the score is the sum.
  - `same_answers(saved: Any, sent: dict) -> bool` — `False` unless `saved` is a dict; same keys; per key: lists compare as `sorted()` lists (a repeated id never equals a clean pick), strings exactly, dicts by `==`.
- Produces (API): `UserItemState.last_marks: dict | None` (JSON). `QuizSubmitResponse.marks: dict[str, str]`. `QuizRevealResponse.marks: dict[str, str] | None`. `ItemStateResponse.last_marks: dict | None = None`. `PreviewCheckRequest(answers: dict[str, list[int] | str | dict[str, str]])`. `PreviewCheckResponse.marks: dict[str, str]`.

- [ ] **Step 1: Write failing tests**
  - service: `test_mark_of` — `(2,2)→"correct"`, `(0,2)→"incorrect"`, `(1,2)→"partial"`, `(0,0)→None`; `test_grade_quiz_omits_zero_point_question`; `test_same_answers` — `[3,1]`/`[1,3]` True; `[1,1]`/`[1]` False; `"3.0"`/`"3"` False; `{"a":"z1","b":"z2"}`/`{"b":"z2","a":"z1"}` True; `None`/`{}` False; `[1]` (a list) / `{}` False.
  - API: `test_submit_returns_marks` (q1 wrong, q2 right → `{q1: "incorrect", q2: "correct"}`; no per-question points anywhere in the response); `test_submit_multi_choice_partial_mark`; `test_marks_in_state_and_reveal`; `test_marks_match_score_after_author_edit` (flip the correct option after the attempt: state keeps the stored marks).
  - `test_marks_hidden_with_answers` in `test_past_courses.py` (where `last_answers` is `None`, `last_marks` is `None`).
  - preview: `test_check_returns_marks`.
  - migration: an existing row keeps its score and gets `last_marks` `None`.
  - seeds: demo seed rows have `last_marks` equal to `grade_quiz` of their answers. Dashboard smoke seed: `test_smoke_seed_quiz_fields` — a scored row has count 1, its score, answers `None`, marks `None`; an unattempted row has all four cleared, also when it held old answers and marks before a rerun.
  - `test_reveal_legacy_list_answers` in `test_student.py`: saved answers a non-empty list, count at max → `/reveal` 200, every `student_answer` `None`.
- [ ] **Step 2: Run them, expect failures** — `backend/.venv/bin/pytest backend/tests/test_quiz_service.py backend/tests/test_quiz_api.py backend/tests/test_preview_quiz.py backend/tests/test_past_courses.py backend/tests/test_migration_quiz_marks.py backend/tests/test_seed_site_demo.py -q` → FAIL.
- [ ] **Step 3: Helpers, column, migration** — revision `d3a7e5c1b9f4`, `down_revision = 'f4c2a8e6b9d1'`, `op.add_column("user_item_states", sa.Column("last_marks", sa.JSON(), nullable=True))`; downgrade drops it; no backfill.
- [ ] **Step 4: Use `grade_quiz`** in submit (writes `last_marks=grade.marks` in the same `update(...)`, returns `marks`), preview check (`PreviewCheckRequest`, returns `marks`) and the demo seed (`_score` goes). Reveal treats non-dict saved answers as `{}` (no `.get` on a list) and returns `marks=state.last_marks`; `student.py` sets `last_marks=None if shown.hides_answers else s.last_marks`. Dashboard smoke seed: a row with a score gets `attempt_count=1`, `last_answers=None`, `last_marks=None`; a row without one gets all four cleared (count 0); the same on rerun.
- [ ] **Step 5: Run** `backend/.venv/bin/alembic -c backend/alembic.ini upgrade head`, Step 2, then the whole backend suite → PASS.
- [ ] **Step 6: Review (Opus + Codex), fix, commit** `feat(quiz): grade each question and save its mark`

---

### Task 2: Server guards — expected attempt, same answers, finish endpoint

**Files:**
- Modify: `backend/mathion/api/quiz.py`, `backend/mathion/schemas.py`, `backend/mathion/main.py:227-231`
- Create: `backend/tests/test_quiz_finish.py`
- Test (existing ones that submit identical answers repeatedly get varied answers; no-answer-key assertions stay): `test_quiz_api.py:150-172,218-231,298-314`, `test_progress_per_run.py:155-164,206-207,338-345,488-510` (the concurrency test now expects one success and one refusal for identical answers), `test_change_numbers.py:269-278` (write-route inventory gains `/api/items/{item_id}/finish`), `test_dnd_student.py:99-111` (the reveal loop varies the numeric answer, e.g. `"0"`, `"1"`, `"2"`, ending on `"2"`; both pre-limit 403 checks stay)

**Interfaces:**
- Consumes: `same_answers`, `grade_quiz` (Task 1).
- Produces:
  - `QuizSubmitRequest.attempt: int | None = Field(default=None, ge=0)`; a `model_validator` refuses (422) a body that sets `attempt` without naming `run_id` (null allowed), so a counted submit always passes `was_named=True` to `save_run_id`. A body without `attempt` keeps today's run inference.
  - `QUIZ_CHANGED = "This quiz changed in another tab or window. Its latest result is shown."`; `class QuizChanged(HTTPException)` (409); `main.py` handler adds `"error_code": "quiz_changed"`.
  - `SAME_ANSWERS_DETAIL = "Change at least one answer first."` (409, no code).
  - `POST /api/items/{item_id}/finish`, body `QuizFinishRequest(attempt: int = Field(ge=1), run_id: int | None, user_id: int | None = None)` — `run_id` has no default, so it is always named; reply `QuizFinishResponse(item_id, attempt_count, max_attempts, score_correct, score_total, last_answers: dict, marks: dict[str, str] | None)`.

Submit, after today's access, answers and formula checks: (1) `attempt` given and ≠ stored count → `QuizChanged` (before the max check, so a stale page at the limit also gets `quiz_changed`); (2) count ≥ max → `Max attempts reached`; (3) `same_answers(state.last_answers, data.answers)` → `SAME_ANSWERS_DETAIL`; (4) grade; (5) `update ... where id == state.id, attempt_count == <count read>, attempt_count < max`; call `advisory.interleave_hook("quiz_counted_update")` just before the update (also in finish); on 0 rows roll back, re-read, and raise `QuizChanged` if `attempt` was given, else `Max attempts reached` if count ≥ max, else `QuizChanged`.

Finish: `check_for`; `_quiz_item`; `save_run_id(db, user, version, data.run_id, True)` (enrolment lock); `_check_quiz_access(active=True)`; quiz type; no row or count 0 → 409 `"Nothing to finish yet"`; `attempt ≠ stored` → `QuizChanged`; stored == max (and so `attempt == max`) → 200 with the saved result; else `update ... where id == state.id, attempt_count == attempt, attempt_count < max` → `attempt_count = max`, exactly one row or `QuizChanged`. The response is built while the lock is held, then `db.commit()` before returning (`get_db` does not commit). Saved answers that are not a dict come back as `{}`.

- [ ] **Step 1: Write failing tests**
  - `test_stale_attempt_refused` (count 1, submit `attempt: 0` → 409 `quiz_changed`, count 1); `test_stale_attempt_at_limit_is_quiz_changed` (count = max, `attempt` = max−1 → `quiz_changed`); `test_same_answers_refused`; `test_submit_without_attempt_keeps_working` (two different submits without `attempt` → 200; a third equal to the second → same-answers 409).
  - finish: `test_finish_keeps_the_score` (1 attempt at 1/2 → `attempt_count == max`, score 1/2, answers and marks as saved; `/reveal` then 200); `test_stale_finish_refused` (count 2, `attempt: 1`); `test_finish_replay_after_finish_is_stale` (`attempt: 1` after finishing 1→3); `test_finish_at_max_is_idempotent` (`attempt: 3` → 200); `test_finish_needs_an_attempt`; `test_finish_touches_only_own_row` (another student at the same count keeps theirs); `test_finish_not_enrolled` (403); `test_finish_ended_enrolment_refused`; `test_finish_wrong_run_refused` (`run_changed`); `test_finish_legacy_list_answers` (saved answers a list → 200, `last_answers == {}`, `marks` `None`; `/reveal` then 200); `test_finish_is_saved` (read the row in a separate session after the call: count == max); `test_counted_submit_needs_run_id` (`attempt` without `run_id` → 422; with `run_id: null` → today's checks); `test_submit_and_finish_race` (count 1 of 3; a submit with `attempt: 1` and a finish with `attempt: 1` run in two threads with separate sessions, with the `concurrency` fixture; a `threading.Barrier(2)` is monkeypatched onto the `quiz_counted_update` hook so both wait after reading count 1 and before the guarded update (pattern of `test_two_first_saves_at_once_make_one_record`, `test_progress_per_run.py:490`, which hooks `quiz_first_row`) → one 200, one `quiz_changed`; the saved count, answers, score and marks belong to the winner).
- [ ] **Step 2: Run, expect failures** — `backend/.venv/bin/pytest backend/tests/test_quiz_api.py backend/tests/test_quiz_finish.py -q`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run Step 2, then the whole backend suite** → PASS.
- [ ] **Step 5: Review (Opus + Codex), fix, commit** `feat(quiz): refuse stale or repeated attempts; finish a quiz early`

---

### Task 3: Frontend data layer — types, comparison, store, sources, drafts

**Files:**
- Modify: `frontend/src/lib/types.ts`, `frontend/src/stores/currentCourse.svelte.ts:331-368`, `frontend/src/stores/quizDrafts.svelte.ts`, `frontend/src/lib/studentSource.ts`, `frontend/src/lib/pastSource.ts:72`, `frontend/src/lib/preview/previewSource.ts` (only what type-checking needs: entries carry `last_marks`, replies carry `marks`, a `finish` that rejects with `quiz_changed`, `busy` returning `false`), `frontend/src/components/items/QuizItem.svelte:204` (interim: passes `attemptsUsed` as `attempt`)
- Create: `frontend/src/lib/quiz/sameAnswer.ts`, `frontend/src/tests/sameAnswer.test.ts`
- Test: `quizDrafts.svelte.test.ts`, `currentCourse.recordQuizAttempt.test.ts`, `currentCourse.test.ts:271-300`; fixtures and exact body/argument assertions in `studentSource.test.ts:49-52`, `pageSource.svelte.test.ts:148-161`, `runMove.svelte.test.ts:198`, `QuizItem.svelte.test.ts:107-116,2163`, and every `previewSource.test.ts` call to `submit` (it gains the fourth `attempt` argument), its mocked check replies (add `marks`) and its exact-response assertions

**Interfaces:**
- Produces:
  - `types.ts`: `Mark = 'correct' | 'partial' | 'incorrect'`; `Marks = Record<string, Mark>`; `ItemStateEntry.last_marks: Marks | null` (required); `QuizSubmitRequest.attempt: number`; `QuizSubmitResponse.marks: Marks`; `QuizRevealResponse.marks?: Marks | null`; `PreviewCheckResponse.marks: Marks`; `QuizFinishResponse = { item_id: number; attempt_count: number; max_attempts: number; score_correct: number; score_total: number; last_answers: Record<string, Answer>; marks: Marks | null }`.
  - `sameAnswer.ts`: `sameAnswer(a: Answer | undefined, b: Answer | undefined): boolean` (the server's rules); `sameAnswers(a: Record<string, Answer>, b: Record<string, Answer>): boolean`; `shownMarks(marks: Marks | null, saved: Record<string, Answer> | null, current: Record<string, Answer>): Marks` — keeps a mark only where `sameAnswer(current[q], saved[q])`.
  - `StudentSource.submit(itemId, answers, runId, attempt: number)` (posts `attempt`); `StudentSource.finish(itemId: number, attempt: number, runId: number | null): Promise<QuizFinishResponse>` (posts `{ attempt, run_id, user_id }` through `own`); `StudentSource.busy(itemId: number): boolean` (reactive; `false` for the default and past sources). Past source `finish: refuse`.
  - Store: `blankEntry` (both copies) sets `last_marks: null`; `recordQuizAttempt` writes `last_marks = res.marks`; `recordQuizResult(r: QuizFinishResponse): void` writes count, max, answers, score and marks unless the store has a higher count, keeps `is_covered`/`time_spent`/`last_visited_at`, sets `is_covered`, and calls `wrote(key)`. After a state load has merged (`keepLocalWrites`), and after `recordQuizAttempt`/`recordQuizResult`, every quiz whose count ≥ max has its draft dropped with `dropDraft(draftKey(runId, itemId))`.
  - Drafts: an entry is `{ owner, answers, retry?: { base: number; edited: string[] }, parked?: boolean }`. `setDraft(key, answers, retry?)` keeps a draft whose `retry.edited` is non-empty even when no answer holds anything; `getRetry(key): { base: number; edited: string[] } | undefined`; `takeDraft`/`restoreDraft` carry `retry`. `restoreDraft(key, held, { parked: true })` marks a draft kept for Try again; `isParked(key): boolean`; `unpark(key)` clears the flag. `rebaseDraft(key, attempt: number, answers: Record<string, Answer>)`: for a draft with `retry` and `retry.base < attempt`, every question not in `edited` takes `answers[q]`, `edited` is recomputed with `sameAnswer` (an edit equal to `answers[q]` leaves it), `base = attempt`; an empty `edited` clears the draft, else it is saved; the parked flag is kept. The store calls it for every quiz entry it installs with a higher count (`recordQuizAttempt`, `recordQuizResult`, the merge after a state load), whichever item is open. The quiz also calls it right after every `restoreDraft`, with the store's current entry, since a draft held by an in-flight submit missed any rebase in the meantime.

- [ ] **Step 1: Write failing tests** — `sameAnswer.test.ts` (the Task 1 cases; `shownMarks` keeps unchanged questions' marks only; `null` marks → `{}`); drafts (`retry` with an emptied answer is kept; `getRetry` returns it; a restored draft keeps `retry`; a parked restore is reported by `isParked` until `unpark`); store (`recordQuizAttempt` writes `last_marks`; `recordQuizResult` with a lower count is ignored; `delayed load does not undo a finish` — start a load, `recordQuizResult`, resolve the load with the older entry → the finished entry stays; a load with a used-up quiz drops its draft; `rebaseDraft` merges unedited questions, shrinks `edited`, clears an all-equal draft and keeps `parked`; `a load with a newer attempt rebases a parked draft of an item that is not open`; `a restored draft is rebased on the current entry`).
- [ ] **Step 2: Run, expect failures** — `cd frontend && npm test -- sameAnswer quizDrafts currentCourse`.
- [ ] **Step 3: Implement**, then fix every literal and fixture `npm run check` and the tests report.
- [ ] **Step 4: Run** the frontend suite, check and gate → green.
- [ ] **Step 5: Review (Opus + Codex), fix, commit** `feat(quiz): marks, finish and retry drafts in the student data layer`

---

### Task 4: Marks on the questions — QuestionList and past-run view

**Files:**
- Modify: `frontend/src/components/items/quiz/QuestionList.svelte`, `frontend/src/components/items/PastQuizItem.svelte`, `frontend/scripts/visual-refresh-gate.sh` (the `QuestionList.svelte` tag allowlist at `:1536-1537` gains `svg` and the SVG shape tags used, e.g. `path`, `polyline`, `circle`; pinned markup `:1721-1753,1907-1919`; the CSS inventory `:3502-3538` for `.q-mark`)
- Create: `frontend/src/tests/QuestionList.marks.svelte.test.ts`
- Test: `frontend/src/tests/pastCourses.svelte.test.ts:399-451`

**Interfaces:**
- Consumes: `Marks` (Task 3).
- Produces: `QuestionList` prop `marks?: Marks | null` (default `null`). Each `.q-block` with a mark renders, after `.q-counter`, `<span class="q-mark {mark}">` with an `aria-hidden` SVG (check / cross / half circle) and the word as real text.

- [ ] **Step 1: Write failing tests** — `marks shown by question` (three words in order, each `.q-mark` has an `svg`); `no marks prop → no .q-mark`; past view: `past run with attempts left shows marks` (from `entry.last_marks`), `hidden answers show no marks`, `used-up past quiz shows the entry's marks` (entry and reveal marks differ; the entry's show before and after the reveal loads), `failed reveal keeps the entry's marks`. The past view always reads marks from its course state entry, never from the reveal.
- [ ] **Step 2: Run, expect failures.**
- [ ] **Step 3: Implement.** Colours from the reveal marks' status tokens in `SingleChoiceQuestion.svelte`; partial uses a warning status token if the theme has one, else `--muted`.
- [ ] **Step 4: Run** suite, check and gate → green.
- [ ] **Step 5: Browser pass**: a past run shows marks.
- [ ] **Step 6: Review (Opus + Codex), fix, commit** `feat(quiz): show a mark on each question`

---

### Task 5: Live preview — marks, one check at a time, finish, limit changes

**Files:**
- Modify: `frontend/src/lib/preview/previewSource.ts`, `frontend/src/lib/preview/previewState.svelte.ts` (reactive busy set), `frontend/src/lib/preview/coldLoad.ts:36-87`
- Test: `frontend/src/tests/previewSource.test.ts` (replace the identical-second-submit, pending-as-max and late-overwrite assertions at `:68-79,89-113,216-228`; drop its `recordQuizExhausted` use at `:14`), `previewColdLoad.test.ts`, `previewState.test.ts`

**Interfaces:**
- Consumes: Task 3 types and `StudentSource`.
- Produces: `previewChecking = new SvelteSet<string>()` (from `svelte/reactivity`) in `previewState.svelte.ts` keyed `${userId}:${itemId}` (module-level, so it survives leaving the quiz); preview `busy(itemId)` reads it. Preview `submit(itemId, answers, runId, attempt)` and `finish(itemId, attempt, runId)` refuse like the server: `ApiError(409, QUIZ_CHANGED, 'quiz_changed')` while a check runs for that key or when `attempt` ≠ the saved count; identical answers → `ApiError(409, 'Change at least one answer first.')`.

Rules: a reply is written only if the saved count still equals `attempt` and is below the current saved `max_attempts` (read at write time, not captured at send; else it is dropped and the call throws `quiz_changed`), and the written entry uses that current max; entries carry `last_marks`; reveal fills `marks` from the saved entry (the server's preview reveal keeps its shape); finish sets the saved count to max and returns the saved result; `remark()` writes `last_marks` with `last_score`, but only if, when its check returns, no check runs for that key and the saved entry's count and answers are still the ones it read (else its result is dropped; if it was dropped because a check was running, the saved entry is re-checked once more after that check settles, against the current quiz, and a reveal the quiz already shows takes the new marks); cold load installs its snapshot entry by entry, keeping the current saved entry wherever it has a higher count than the snapshot's or appeared after the load read the state; on load, an entry whose saved count ≥ its saved `max_attempts` gets `attempt_count` = the new max, and any count above the new max is clamped to it; after installing, every entry whose count ≥ max has its draft dropped (`dropDraft`).

- [ ] **Step 1: Write failing tests** — `second check while one runs is refused`; `busy is true while a check runs, also after remount, false after a failed check`; `stale attempt refused`; `late reply after finish is dropped`; `finish sets count to max and keeps marks`; `reveal carries saved marks`; `marks survive a session reload`; `reload re-marks marks with the score`; `used-up quiz stays used up when the limit grows` (3/3 → limit 5 → 5/5) and `…shrinks` (3/3 → limit 2 → 2/2); `open quiz is clamped when the limit shrinks` (4/5 → limit 2 → 2/2); `reload recheck never overwrites a newer submit` (cold load reads attempt 1, a submit saves attempt 2, the recheck then returns → attempt 2 stays); `reload snapshot keeps another quiz's new submit` (quiz A has no attempt; while B is rechecked, A's first submit saves → A keeps attempt 1 after the load); `late check after the limit shrinks is dropped` (check starts at 1/3, reload with limit 1 → 1/1 stays, the reply is dropped); `regrade lands after a dropped check` (same, plus a changed answer key → the 1/1 entry carries the new score and marks, also when the reveal loaded before the regrade); `reload drops the draft of a quiz the new limit used up`.
- [ ] **Step 2: Run, expect failures.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** suite, check and gate → green.
- [ ] **Step 5: Review (Opus + Codex), fix, commit** `feat(preview): quiz marks and finish in Live preview`

---

### Task 6: Student quiz — keep answers on Try again, marks, Submit needs a change

**Files:**
- Modify: `frontend/src/components/items/QuizItem.svelte`, `frontend/scripts/visual-refresh-gate.sh` (pinned QuizItem markup)
- Test: `frontend/src/tests/QuizItem.svelte.test.ts` — update the empty-retry assertions (`:715-724,2174-2189`), retries that reselect the same option (`:364-381`, and the delayed-reload test at `:1804-1827`, which now selects 1012 and expects it before and after the reload: change an answer instead), the description-ids test (`:871-890`: Try again has three ids, the hint last; Show correct answers keeps two), the item-switch test (`:590-616`: assert B's own attempt count directly, and that A's result card and marks are absent; do not click Try again on B) and the failed-send recovery test (`:1320-1341`)

**Interfaces:**
- Consumes: Tasks 3–4.
- Produces: `newest` (derived): the attempt with the higher count of this quiz's own last reply and the store entry, as `{ attempt, answers, score, marks }`; the result card, the answers Try again copies, the marks and the comparison all read it.

Behaviour:
- Result view: form shows `newest.answers`, locked, with `newest.marks`. When Try again is offered, the hint shows under the result (full text if any mark is `incorrect` or `partial`, else the short form) and its id joins `resultDesc`.
- Try again: answers = `newest.answers` fitted to the quiz (unknown questions and option ids dropped, boards through `knownPlacements`); `edited` empty; `base = newest.attempt`; no draft written. Focus goes to the first enabled `input`, `textarea`, `button.dnd-item` or `button.dnd-chip`.
- Editing a question adds it to `edited` when its answer differs from `newest.answers` and removes it when it equals it again; the draft is written with `setDraft(key, answers, { base, edited })`, and when `edited` is empty, `clearDraft(key)`.
- Whenever `newest.attempt` advances during a retry (mounted or on remount), every question not in `edited` takes `newest.answers`; edited questions keep the student's answers; then `edited` is recomputed against the new `newest.answers` (an edit that now equals it leaves the set); the draft is cleared if the set is empty, else rewritten with `setDraft(key, answers, { base: newest.attempt, edited })` (the same rules as `rebaseDraft`, which the store applies to drafts of quizzes that are not mounted, parked ones included).
- Marks during a retry: `shownMarks(newest.marks, newest.answers, answers)`.
- Submit is off while `sameAnswers(answers, newest.answers)`, with title and a visible line `Change at least one answer first.`; it sends `attempt = newest?.attempt ?? 0`.
- The failed-send recovery effect takes a restored draft whenever `edited` is empty (not "no answers on screen"), but never a parked one (Task 7).
- On mount with a parked draft the quiz shows the result view; Try again lays the parked draft over `newest` (edited questions from the draft, the rest from `newest`) and calls `unpark(key)`.
- `Back to my result` (text action in the submit row during a retry): with edits, an `InlineConfirm` (`Drop your changes?`, `Drop`); then the draft and `serverErrors` are cleared and the result view returns.

- [ ] **Step 1: Write failing tests** — `try again keeps answers`; `try again drops answers to deleted questions and options`; `try again creates no draft`; `marks stay on unchanged questions and go on changed ones`; `changing back brings the mark back`; `submit off until an answer changes`; `submit sends the attempt`; `remount keeps edits and marks`; `emptied answer survives a remount`; `newer attempt refreshes unedited questions and keeps edited ones` (mounted and remounted; assert the submitted payload); `reverted edit takes the newer answer` (edit Q1 and Q2, revert Q1, a newer attempt changes Q1 → Q1 shows the newer answer); `edit equal to the newer attempt clears the draft`; `parked draft comes back on Try again` (seed a parked draft directly, since the refusal that parks one arrives in Task 7; result view shows; Try again → edited questions from the draft, the rest from `newest`); `partial merge saves the smaller edit list` (quiz with max 4; edit Q1 and Q2; attempt 2 matches Q1; leave; attempt 3 changes Q1; return → Q1 shows attempt 3's answer, Q2 keeps the edit); `try again drops a placement in a deleted zone` (stored board with a removed zone and a valid placement → the board keeps only the valid one, and so does the submitted payload); `failed send restores the draft over copied answers` (leave, return, Try again, then the failure lands); `back to my result drops edits after a confirm`; `back to my result clears formula errors`; `focus after try again on a full board`; `hint short form when all correct`; `hint is read with Try again`; `reloaded stored result shows marks`; `older reply never replaces a newer stored result`.
- [ ] **Step 2: Run, expect failures** — `cd frontend && npm test -- QuizItem`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** suite, check and gate → green.
- [ ] **Step 5: Browser pass** on the dev servers with a scratch course (single, multiple, numeric, text, drag-and-drop): attempt → marks → Try again → change one → Submit → leave and return mid-retry.
- [ ] **Step 6: Review (Opus + Codex), fix, commit** `feat(quiz): keep answers on Try again and show marks`

---

### Task 7: Student quiz — Finish quiz, refusals, used-up quizzes

**Files:**
- Modify: `frontend/src/components/items/QuizItem.svelte`, `frontend/src/stores/currentCourse.svelte.ts` (remove `recordQuizExhausted`), `frontend/scripts/visual-refresh-gate.sh`
- Test: `QuizItem.svelte.test.ts` (`:1234-1377,1449-1471`; mocked reloads install the newer state). The max-refusal tests at `:166-169,1012-1080,1103-1119,1610-1626,2000-2018` relied on `recordQuizExhausted`: their reload mocks now install an exhausted entry (count = max, saved answers and score), the empty-form assertions expect the saved selection, and their busy, retry and focus checks stay, `currentCourse.recordQuizAttempt.test.ts:85-93` (drop the exhausted test)

**Interfaces:**
- Consumes: `source.finish`, `source.busy`, `recordQuizResult`, `reloadCourse(place?.key, source.load)`, `dropDraft`, `restoreDraft(…, { parked: true })`, `isParked`, `unpark`; error code `quiz_changed`; details `Max attempts reached`, `Change at least one answer first.`.

Behaviour:
- Submit is also off while `source.busy(item.id)` (a preview check still running after a remount).
- `Finish quiz` (secondary, next to Try again; disabled while `source.busy(item.id)`) opens an `InlineConfirm` with `Finish the quiz? You won't be able to try again.` (confirm `Finish quiz`). The confirm captures `newest.attempt` when it opens and closes itself if `newest.attempt` changes. On confirm: `source.finish(item.id, captured, runId)` under the same guards as submit (`sendStillOwned`, `stillIn(place)`, `run_changed` → `courseMoved`, other account → no toast); on success `recordQuizResult`, `dropDraft(key)`, open the reveal.
- Refusals of submit or finish:
  - `Max attempts reached`: `dropDraft(key)` at once, then reload the course state.
  - `quiz_changed` or same answers: `restoreDraft(key, held, { parked: true })` (keeps edits for Try again, never taken by the recovery effect, also after a remount), then reload. A parked draft without `retry` gets `retry = { base: newest.attempt, edited: <questions differing from newest.answers> }` once the reload is `done`. If the reload is `failed` or skipped, `unpark(key)`, so the ordinary recovery takes it back. On mount, a parked draft counts as parked only while a saved result exists (`newest`); otherwise it is an ordinary draft. After a `done` reload the result view shows `newest` with its marks; a draft equal to `newest.answers` is cleared; a draft with edits is kept and comes back on Try again (edited questions from the draft, the rest from `newest`). A `failed` or skipped reload leaves the form and draft as they are.
  - A toast (not for the other-account or 401 cases): the server's text when the reload is `done` or for other refusals; for `quiz_changed` with a `failed` or skipped reload (always in preview), `This quiz changed in another tab or window.` without the claim that the latest result is shown.
- An owned reply (submit or finish) whose count reaches max always calls `dropDraft(key)`, even when `stillIn(place)` is false; course writes and the reveal stay behind `stillIn(place)`.
- `recordQuizExhausted` and its test go; nothing calls it any more.
- Used up (last attempt, finish, or opened later): the form shows the saved answers, score and marks at once; the reveal's marks replace them when it loads; a failed reveal leaves them.

- [ ] **Step 1: Write failing tests** — `finish asks first`; `finish cancelled changes nothing`; `finish confirm closes when a newer attempt lands`; `finish shows the reveal`; `finish off while a preview check runs`; `submit off while a preview check runs, also after a remount`; `late finish reply after sign-out is ignored`; `finish run_changed moves the course`; `quiz_changed shows the newest result` (one-question quiz: the result card and its mark show; an equal draft is cleared; an edited draft comes back on Try again); `quiz_changed with a failed reload keeps the form and draft` (toast without "latest result is shown"); `refused edits survive two newer attempts while away` (max 4; edit Q1 and Q2, submit, open a video; the refusal reload brings attempt 2 matching Q1; attempt 3 changes Q1; return, Try again → Q1 from attempt 3, Q2 edited); `first-attempt refusal with a failed reload keeps the draft usable` (two tabs at 0; the other submits first; the reload fails; remount → the draft is on screen and Submit works); `quiz_changed then remount keeps the newest result shown` (submit an edit, leave and return before the refusal lands; one-question quiz → result card and mark visible, the edit comes back on Try again); `same-answers refusal reloads`; `max refusal drops the draft and reloads`; `final reply after leaving the course drops the draft` (send A, remount, send B, open another course; A uses the last attempt; B then fails → no draft comes back); `last attempt shows submit marks before the reveal`; `reveal marks replace different submit marks`; `failed reveal keeps the saved marks`; `reopened used-up quiz shows saved answers while the reveal loads`.
- [ ] **Step 2: Run, expect failures.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** frontend suite, check and gate, then the whole backend suite → green.
- [ ] **Step 5: Browser pass**: finish at full marks; finish after giving up; a second tab submits, the first is refused and shows the newest result; Live preview finish and reload.
- [ ] **Step 6: Review (Opus + Codex), fix, commit** `feat(quiz): finish a quiz early; stale attempts show the newest result`

---

### Task 8: Website, changelog, whole-branch review

**Files:**
- Modify: `site/learning.html:68-71`, `site/index.html:46,69-70`, `site/authoring.html:144`, `site/shots.json:34-41`, `site/img/gallery-quiz.png`, `CHANGELOG.md`

- [ ] **Step 1: Page text** (plain, factual): after each attempt each question shows Correct, Partly correct or Incorrect; Try again keeps the answers, and at least one must change before Submit; Finish quiz ends the quiz early and shows the correct answers.
- [ ] **Step 2: Re-capture the quiz picture** — ports 8000 and 5173 free (stop my dev servers first); `backend/.venv/bin/python -I site/tools/capture.py --apps <apps folder> --only gallery-quiz.png`; the shot shows marks after attempt 1; update its caption in `shots.json`; run the checks in `site/tests/`.
- [ ] **Step 3: CHANGELOG** under `## Unreleased`: a `### Quizzes` section with three plain bullets (marks; kept answers with a change needed; Finish quiz).
- [ ] **Step 4: Whole-branch review**: Opus + Fable, then Codex once both are clean.
- [ ] **Step 5: Commit** `docs(site): quiz marks, kept answers and Finish quiz`
