# Past courses Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. The controller implements every task
> itself (owner's rule); each task's uncommitted diff is reviewed by Opus, then Codex, before its commit.

**Goal:** Every run starts fresh, a student can join a new run once the old one has ended, and past courses can be
read under "Past courses".

**Architecture:** The current run is stored on the student's enrolment and changes only through one module.
Progress rows carry a run. Past pages are the normal student pages with a read-only source given to them when they
open, and a past-run parameter on the server's read routes.

**Tech Stack:** FastAPI, SQLAlchemy 2, Alembic, Postgres 17; Svelte 5 runes, vitest. No new packages.

**Spec:** `docs/superpowers/specs/2026-12-19-past-courses-design.md`

## Global Constraints

- Branch `feat/past-courses`, local only. One commit per task, after its reviews and the owner's OK.
- One pytest at a time. Frontend green = exit 0 and no "Unhandled" line. `npm run check`: 0 errors, 11 warnings.
- Every task with pages gets a browser pass on the dev servers before its commit (scratch course and accounts).
- The dev database is migrated only after the owner's OK (end of Task 3), with a dump taken first.
- "Ended" = `end_date < date.today()`, as in `api/versions.py`. Run order = latest end, then start, then id.
- Locks in ascending order (`api/advisory.py`): ENROLLMENT(course) before any other, and outside savepoints. Whatever
  changes rosters, groups, runs or a version's disabled state takes it alone; a hand-in takes it shared, until its
  commit. Track and quiz saves hold only the student's own enrolment row (`FOR SHARE`): a move of that student waits for
  the save, and an import or an unpublish that is waiting does not stop a whole class from saving. After the lock, run,
  version, enrolment, roster row and group are read again (`populate_existing`; gone → 404) before the checks on them.
  Rights are checked once, before the lock; a change of rights meanwhile does not stop the request. `begin_snapshot`
  commits, so only reads use it.
- Tasks 1-3 are separate commits but belong together: no database with real data is migrated before Task 3 is done,
  and nothing is released before Task 4: until then the pages name no run.
- Texts, word for word:
  - "You have been moved to another run of this course." / "You are no longer enrolled in this course."
  - "These dates would put N students in two runs at the same time." (one: "1 student")
  - "This is an earlier version of the course. You are now in a newer version." + link "Open the current course"
  - "This is an earlier run of the course." + the same link
  - "You are no longer enrolled in this course. You can still read it."
  - Heading "Past courses"; card label "Past course".
- Code comments: one short plain line.

## Review Focus

1. A tab left open across the update, or across a move to another run: its saves must not be lost or land in the
   wrong run (Tasks 3, 4).
2. Back and Forward between a past and the current page of the SAME version: no marks, answers or writes cross over
   (Tasks 4, 7, 8).
3. A student who is also a course admin or the superuser: student pages follow the enrolment, not the role
   (Tasks 3, 6).
4. A run whose end date is today: still going on every page and in every check (Tasks 2, 5, 6).
5. Old data with two active enrolments or two published runs: one current run, nothing lost (Task 1).
6. A course load that overlaps a move, a sign-out or a second load of the same page: never a mix of two runs, and an
   old load never ends a newer one (Tasks 4, 7).

---

### Task 1: The two tables and the update

**Files:** Create `backend/alembic/versions/b4d8f2a6c1e9_progress_per_run.py`, `backend/tests/test_migration_progress_per_run.py`.
Modify `backend/mathion/models_auth.py`.

**Produces:** `StudentEnrollment.run_id: int | None` (FK runs, SET NULL), `UserItemState.run_id: int | None`
(FK runs, CASCADE), indexes `uq_user_item_state_run (user_id, item_id, run_id)` and
`uq_user_item_state_no_run (user_id, item_id) WHERE run_id IS NULL`; `uq_user_item_state` is dropped.

- [ ] Tests, each seeding the old shape with `_rerun_migration` (pattern: `test_migration_one_admin_last_seen.py`):
  - `test_running_run_becomes_current`: active on v1, published run going on v2 → active only on v2, its run stored
  - `test_two_running_runs_keep_the_one_shown_today`: latest start, then highest id
  - `test_ended_runs_published_first`: no running run → enrolment stays, run = published ended last on its version
  - `test_two_active_enrolments`: newest on an enabled version stays, the other ends
  - `test_ended_enrolment_gets_its_run_and_stays_ended`; `test_enrolment_without_a_run_keeps_none`
  - `test_taken_off_by_old_address_stays_off`: only inactive enrolments, on the roster of a running run
  - `test_progress_copied_to_every_run_of_the_version`: all columns equal in each copy, no row without a run left
  - `test_progress_without_a_run_kept`; `test_run_of_another_version_gets_nothing`
  - `test_one_row_per_run_and_one_without`: duplicates raise IntegrityError in both cases
  - `test_downgrade_refuses_when_progress_was_copied`: "Restore the backup taken before the update."; and
    `test_downgrade_works_without_copies` (the other migration tests step back through it on an empty database)
- [ ] Run them: fail (no such revision). Write the migration, in this order, in one transaction:
  columns, old unique rule dropped → running run per user and course (only with an active enrolment) → extra active
  enrolments → run for every other enrolment → progress rows get the first of the student's runs of that version →
  `INSERT … SELECT` of a copy for each further one → new indexes. `mathion update` stops the app first.
- [ ] Run the file, then the whole backend suite: green.

### Task 2: One module decides the current run

**Files:** Create `backend/mathion/api/current_run.py`, `backend/tests/test_current_run.py`. Modify
`api/roster_ops.py`, `api/run_roster.py`, `api/runs.py`, `api/versions.py` (lock in disable/enable),
`api/enrollment.py`, `api/groups.py` (lock), `api/student_mini_projects.py` (no `warn=`), `student_runs.py`,
`tests/publishing.py`, `tests/test_co_admin_run_access.py` (route list), and tests that insert roster rows directly.

**Produces** (`api/current_run.py`; the caller holds ENROLLMENT and commits):
- `has_ended(run: Run) -> bool`
- `after_added(db, user_id: int, run: Run, *, new_place: bool = True) -> None`; without a new place (added or imported
  again) only somebody without a current run moves
- `lock_enrolments(db, course_id: int) -> None`, `locked_run(db, run: Run) -> Run`: lock, then read again (gone → 404)
- `after_run_live(db, run: Run) -> None`: a published run was published or got new dates; does nothing if it has ended
- `after_left(db, user_id: int, run: Run) -> None`
- `before_run_deleted(db, run: Run) -> None`: active enrolments follow the table; an ended one only loses its stored
  run and stays ended
- `enrol(db, user_id: int, version: CourseVersion, run: Run | None) -> StudentEnrollment`: makes this the one active
  enrolment; replaces `_enroll_user`, also in `enroll_direct` and `test_concurrency_enrollment.py`. The published-block
  check moves to its callers.
- `student_runs.current_run_ids(db, user_id, course_id=None) -> dict[int, int]`: now reads the stored run, and only
  a published one on an enabled version (its users show mini-projects, teachers and photos)

- [ ] Tests: one per row of the spec's table in section 4 and per bullet under it, among them
  `test_add_to_running_run`, `test_add_to_ended_run_keeps_running_one` (an inactive enrolment is made),
  `test_add_to_later_ended_run`, `test_removed_by_mistake_returns_to_last_year`,
  `test_removed_falls_back_published_then_unpublished_then_disabled`, `test_last_run_left_ends_enrolment_keeps_run`,
  `test_unpublish_and_publish_again_moves_nobody`, `test_ended_run_edited_moves_nobody`,
  `test_day_passing_moves_nobody`, `test_run_ending_today_is_going`, `test_disable_enable_moves_nobody`,
  `test_delete_moves_students`, `test_delete_leaves_ended_enrolments_ended`, `test_never_two_active` (checked after every step of a random sequence of 200 steps
  with a fixed seed)
  - The one-run-per-student rule is still the old one here; tests needing two published runs set up rows directly.
- [ ] `test_concurrency_enrollment.py`: removal against publish, unpublish against add, date change against add,
  disable against publish: each pair ends in a state the rule allows.
- [ ] Implement. Every route named in the spec's "Two people at once", and group moves, unassigning and disabling a
  group, take ENROLLMENT first; `delete_run` before MINIPROJECT; bulk removal before its savepoints.
- [ ] Retire `DELETE /api/courses/{course_id}/students/{user_id}` with its tests; a test expects 404 (the catch-all for
  `/api/*`). The old "two active runs" warning test becomes a test of the stored run.
- [ ] Whole backend suite green.

### Task 3: Progress per run, on the server

**Files:** Modify `student_runs.py`, `api/student.py`, `api/quiz.py`, `api/dashboard.py`, `schemas.py`,
`scripts/{seed_teaching_dashboards_smoke,seed_slice3_surfaces,seed_site_demo}.py` (store the run; progress rows get
it), `tests/{test_dashboard_progress,test_dashboard_item_drilldown,test_seed_site_demo}.py`. Create
`backend/tests/test_progress_per_run.py`.

**Produces:**
- `student_runs.save_run_id(db, user, version, named: int | None, was_named: bool) -> int | None`: the run to save
  under. Holds the enrolment row until commit. 409 `error_code: "run_changed"`, detail "You have been moved to another run of this course.", when the named
  run is not the stored one or the enrolment has ended (the page then finds out which, Task 4). Not named (a page
  from before the update): the stored run, but 409 if the student or admin is or was on another run of this version (a roster
  row or progress there), and 403 "Access denied" for an ended enrolment.
- `TrackItemRequest.run_id: int | None = None`, `QuizSubmitRequest.run_id: int | None = None` (`was_named` comes from
  `model_fields_set`)
- `StateJsonResponse.run_id: int | None`, `MyVersionResponse.run_id: int | None`: both the stored run, published or not
- `GET /api/items/{id}/reveal` reads the stored run's record
- `_check_quiz_access` is split into a read and a write check, so a named run gets its 409 before any 403. Course
  admins without an enrolment still cannot submit, as now

- [ ] Tests: two runs of one version keep separate marks, attempts, score, time, dashboard, drill-down and
  `/my-courses` counts; a new run starts with 0 attempts; taken off and added again continues; a named old run → 409
  and nothing written, for track and submit; no run named → saved to the stored run, or 409 after a
  move within the version; an admin or the superuser
  without an active enrolment → "no run", with one → the run; an ended enrolment cannot save, named (409) or not (403); two first saves at once →
  one row (interleave hooks `track_first_row`, `quiz_first_row`); a move waits for a save in
  progress and the save stays in its run; a deleted run takes its progress with it.
- [ ] Implement. The first insert runs inside `db.begin_nested()` (with `db.add` in it), so a conflict no longer gives
  up the locks.
- [ ] Suite green. Then ask the owner before migrating the dev database (dump first, into the workspace).

### Task 4: Progress per run, on the pages

**Files:** Modify `stores/currentCourse.svelte.ts`, `stores/quizDrafts.svelte.ts`, `lib/studentSource.ts`,
`lib/coverage.svelte.ts`, `components/items/{ItemRouter,PageItem,VideoItem,InteractiveAppItem,QuizItem}.svelte`,
`lib/preview/{previewSource,coldLoad}.ts`, `lib/types.ts`, and their tests.

**Produces:**
- `CourseSnapshot.runId: number | null`, `isActive: boolean`
- `currentPlace(): Place | null`, `stillIn(place): boolean`: whose course, version and run an item was opened in; a late
  answer counts only while that is still the open one
- `courseMoved(from: Place | null): Promise<void>`: does nothing when the course was loaded anew since; away from the
  course's student pages it only lets go of the course. Else reads `/my-version` first. No longer active, or 404: clears
  the course and its drafts, shows "You are no longer enrolled in this course." and opens `/courses` (from Task 8 the past page). Else
  reloads and shows the other sentence. One toast per move. An ordinary load that finds another run than this tab last
  showed says it too, and drops the old run's drafts. If the open sequence is not in the new version, the course page opens.
- every load has its own identity: only the newest one of this session may store its result; an overtaken load settles
  with the newest one's result or error, as `coldLoad` does. It is stored only when `/my-version` and `/state` name the
  same run; otherwise it loads once more, then the normal load error
- `StudentSource.track(itemId, payload, runId)`, `.submit(itemId, answers, runId)`; the item takes `runId` when it is
  built, never at send time
- `draftKey(runId: number | null, itemId: number): string`; every function of `quizDrafts` takes
  this key, and clearing walks the keys as text
- `CoverageTracker.markCovered(): Promise<boolean>`: true only when the server accepted it; `CoverageOpts.onMoved`;
  `keepCovering(tracker, accepted)`: tries again every 15 s, for texts and apps. "Mark as watched" that fails says
  "Could not mark as watched. Try again."
- a quiz whose reveal is refused loads the course once, in case the student is in another run
- `GET /items/{id}/reveal` answers `run_id`; the answers of another run are not shown, the page moves instead
- a save and a reveal also name `user_id`; another account signed in since gives 409 `other_account` and the app reloads, as profile
  saves do (`check_for`). A sign-in always clears the open course

- [ ] Tests: the run goes with every track and submit; 409 `run_changed` → one reload, one toast, drafts of the old
  run gone, the item built anew (`{#key}` on item, run and a
  counter that `courseMoved` raises); its tracker stops for good after `run_changed`; a late answer for the old run changes nothing; a reload
  after a move keeps no local marks; a draft in run A is not shown in run B; a failed or refused track leaves the item
  unmarked, and a page item tries again after 15 s; the last flush on leaving names the old run; taken off the
  course → the other sentence and `/courses`; a move between the requests of one load; A → B → A; another account finds
  no drafts; preview unchanged. (The CSV is made from the teacher's table; Task 3 tests that the table differs per run.)
- [ ] Implement; `npm test`, `npm run check`.
- [ ] Browser pass: take a quiz, get moved by the teacher in a second browser, submit → message, fresh quiz, all
  attempts left; teacher's table for both runs.

### Task 5: Joining a new run

**Files:** Modify `api/roster_ops.py`, `api/run_roster.py`, `api/runs.py`, `components/runs/PublishConflictsModal.svelte`,
`components/runs/RunOverviewTab.svelte`, `pages/runs/{RunListPage,RunDetailPage}.svelte`;
tests beside them; `tests/conftest.py`, `test_run_roster_active_constraint.py`, `test_active_constraint_helpers.py`
(their runs end on 2026-06-01 and would no longer clash: move them into the future).

**Produces:** `find_student_active_conflicts(db, user_id, *, run: Run, end_date: date | None = None)` returns the
student's other published runs that have not ended, and nothing when `run` (with `end_date`, if given) has ended; `PATCH /api/runs/{id}` answers a clash with the same 409 body as publishing;
`PublishConflictsModal` gets `kind: 'publish' | 'dates'`.

- [ ] Tests: add, import, publish and date change, each against an ended, a going and a future run; a run ending today
  still blocks; the day after it does not; only clashes the change creates are refused (a title edit with an old
  clash passes); the texts for one and several students; last year's roster unchanged after the move;
  two at once: a date change against an add, and against a publish, never leave two running runs.
- [ ] Pages: a refused date change opens the modal with its own heading, "Nothing was changed" at the bottom, and
  puts the old date back; both delete dialogs say that students' progress in the run is deleted too.
- [ ] Browser pass: add last year's student to this year's run; extend last year's run into this year's.

### Task 6: Who may read and write

**Files:** Modify `student_runs.py`, `api/submission_files.py`, `api/submissions.py`, `api/evaluations.py`,
`api/run_assets.py`, `api/assets.py`, `api/student.py`, `api/quiz.py`, `api/student_mini_projects.py`,
`photo_access.py`, `schemas.py`, `lib/studentMiniProjects.ts`, `pages/MiniProjectDetailPage.svelte`.
Create `api/past_courses.py`, `backend/tests/test_past_courses.py`, `backend/tests/test_group_work_access.py`; the new route joins the list in
`test_co_admin_run_access.py`.

**Produces:**
- `submission_files.student_work_group(db, run, mp, user_id) -> Group | None`: the one check for submissions,
  evaluations and feedback files (published run, enabled version, published mini-project and block, own group)
- `student_runs.is_retaking(db, user_id, course_id) -> bool`: the current run has not ended
- `student_runs.past_run(db, user_id, run_id) -> Run | None`
- without `past_run`, an ended enrolment (a left version) reads its stored run, under the same `is_retaking` limit
- `past_run: int | None` query parameter on `/versions/{id}/state`, `/items/{id}/reveal`,
  `/courses/{slug}/mini-projects`, `/courses/{slug}/my-teachers` and the mini-project detail; 404 when it is not a
  past run of this student
- `POST /api/mini-projects/{id}/submissions` takes the form field `group_id`; a mismatch → 409
  `error_code: "group_changed"`; no `group_id` → 400 "Reload the page and hand in again." (an older page shows the
  text of a 400, not of a 409)
- `GET /api/my-past-courses -> list[PastCourseResponse]` and
  `GET /api/courses/{slug}/past/{kind}/{id} -> PastCourseResponse` (`kind` is `run` or `version`):
  `{course, version_id, run: {id, title, start_date, end_date} | None, total_items, covered_items,
  notice: "newer_version" | "earlier_run" | "left", is_current: bool}`
- `/my-version` without an active enrolment on an enabled version also answers `past: {kind, id}` of the first card

- [ ] Tests: the whole table of spec section 7 as one parametrised test (route × current, past, left, stranger ×
  normal, disabled version, unpublished run, unpublished block); another group's work; another student's past run;
  files of the version and of the run; a past quiz during a retake gives the score and no answers, reveal → 403, for a
  past run and for a left version, both given once the current run has ended; handing in for a past run → 403; moved to another group before and during the
  upload → 409 and no file left on disk; photos of past teachers, group and named people yes, others no; order of the
  list; each notice.
- [ ] Implement. The file is written to its temporary place first, then shared ENROLLMENT, MINIPROJECT, SUBMISSION, and
  every check again. `test_concurrency_mini_project.py` and `test_concurrency_submission.py` follow the new order (park
  before ENROLLMENT; their student gets an enrolment).
- [ ] The mini-project page ties a chosen file to the run, project and group shown at that moment. If a refresh or the
  server's `group_changed` brings another one, the file is dropped and the page says "You have been moved to another
  group. Check the page and hand in again." A test covers the refresh with a file already chosen. Opening another
  mini-project drops the file without a message.
- [ ] Suites green; browser pass of handing in.

### Task 7: Each page has its own source

A change without any visible effect, so past pages can share a tab with current ones.

**Files:** Modify `lib/studentSource.ts`, `stores/currentCourse.svelte.ts`, `App.svelte`,
`pages/{CourseView,SequencePlayer,MiniProjectDetailPage}.svelte`, `components/course/{SequenceLink,MiniProjectLink,
CourseDeadlines}.svelte`, the item components, the preview files that register a source.

**Produces:**
- `provideStudentSource(s: StudentSource): void` and `useStudentSource(): StudentSource` (Svelte context; without
  one: the preview's registered source, else the default)
- `StudentSource` gains `key(slug: string): string`, `readOnly: boolean`, `fetchDetail(slug, blockSlug)`,
  `miniProjectHref(slug, blockSlug)`
- `CourseSnapshot.key`; the store, its single load and `reloadCourse` compare `key`, not `slug`
- `createCoverageTracker(itemId, { postTrack, … })`: `postTrack` is required

- [ ] Tests: a source given at the top reaches the items; a page keeps its source while another opens; two loads of
  one slug with different keys do not share a result or a snapshot; leaving flushes through the page's own source;
  every existing preview test passes unchanged except where it builds a tracker.
- [ ] Implement; full frontend suite; browser pass of the course, the player, a mini-project and Live preview.

### Task 8: The Past courses list and pages

**Files:** Create `lib/pastSource.ts`, `pages/PastCoursePage.svelte`, `components/course/{PastCourseCard,PastNotice}.svelte`,
`components/items/PastQuizItem.svelte`. Modify `routes.ts`, `App.svelte`, `pages/{CourseList,CourseView,SequencePlayer,
MiniProjectDetailPage}.svelte`, `components/course/CourseCard.svelte`, `components/items/*`.

**Produces:** the four addresses of spec section 6; `createPastSource(past: PastCourse): StudentSource` with
`readOnly: true` whose `track` and `submit` throw; `PastCoursePage` loads the past record, shows the notice, keys the
inner page by kind, id and page, and goes to the normal page when `is_current`.

- [ ] Tests: `/my-courses` leaves out ended enrolments (`api/student.py`), so an admin gets the usual admin card; the list (order, texts, hidden when empty, its own error with Retry, the admin's two cards); each notice
  with its link; no track or submit request on any past page, also when leaving it; no "Try again", "attempts left",
  "Mark as watched", "Marked covered once opened", hand-in form, deadlines card or "Overdue"; a past quiz: score
  only, answers, correct answers, never tried; a draft typed in the current course survives a visit; Back and
  Forward; `/courses/:slug` goes to the first past page for a student who has left; a disabled or foreign one →
  "Course not available"; signing out on a past page.
- [ ] Implement with the Svelte autofixer on every changed component; suites; `npm run check`.
- [ ] Browser pass at desktop size and 400 px in Chrome, Firefox and WebKit, with screenshots checked.

### Task 9: Texts and closing

**Files:** `docs/release-notes/past-courses.md`, `site/learning.html`, `site/teaching.html` (the old restriction stands there
twice; every run starts fresh; change the questions if a retaken quiz must count), April design §4 (one line pointing
here). `git rm docs/backlog/student-course-history-page.md docs/backlog/archived-version-banner.md`.

- [ ] Release note: fresh start per run; the two exceptions from spec section 4a; joining a new run; past courses;
  hand-ins only for the current run; deleting a run; going back needs the backup.
- [ ] Both suites, `npm run check`, the production build. Whole-branch review by Opus, then Codex.
- [ ] One Safari look by the owner. Scratch data removed. Merge to local main with the owner's OK.
