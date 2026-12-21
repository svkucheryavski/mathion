# Read-only Runs on a Disabled Version Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On a disabled course version, its runs stay readable for teachers and admins, but every change that reaches students or alters their records is refused, student emails for it are dropped, and the run page shows that read-only state.

**Architecture:** Two small backend helpers in `api/current_run.py` give one refusal (403 "Run version is disabled") under the course's enrolment lock; the dispatcher gains one skip; the frontend gets one shared reason constant and error test in a new `lib/runReasons.ts`, a flag passed from `RunDetailPage` to every tab, and a read-only View of a mini-project.

**Tech Stack:** FastAPI, SQLAlchemy 2, Postgres (pytest via `backend/.venv`), Svelte 5 + vitest (`npm test`).

**Spec:** `docs/superpowers/specs/2026-12-21-disabled-version-read-only-runs-design.md`

## Global Constraints

- Server refusal: HTTP 403, detail exactly `Run version is disabled`; for everyone, admins and superusers included.
- Reason on every disabled control: exactly `This run's course version is disabled.`
- Banner: `This run's course version is disabled: its settings, students, groups, mini-projects, files and grades are read-only until the main admin enables it again.`; the main admin's ends `… until you enable it in the course editor.` with "course editor" linking to the editor.
- Still allowed on a disabled version: all reads and downloads, unpublish, run teachers add/remove, `POST /api/runs/{id}/render`.
- Lock order: course enrolment lock (shared or exclusive) before any mini-project, block or submission lock; never `FOR SHARE` on the version row.
- Code comments: one short plain line. No new dependencies.
- Only one pytest at a time (`pgrep -f bin/pytest` first); run pytest via `backend/.venv/bin/pytest`.
- Frontend green = `npm test` exit 0 and no "Unhandled" line, and `npm run check` clean. Before each UI commit: a browser pass on the dev servers plus the style gate.

## Review Focus

- A teacher with a page opened before the disable: the first refused write must flip the page to read-only, not leave live buttons (Tasks 4-6, the stale-page tests).
- A mini-project whose assignment references a force-deleted run file: View must still show the text (Task 6, the `fallbackHtml` test).
- A grade posted a second before the disable: its email must not reach the student (Task 3, queued-then-disabled test).
- A mini-project with submissions (most rows on an ended run): View must open it, not stay disabled (Task 6, the locked-row tests).
- Batch add on a disabled version: no account may be created (Task 1, batch test counts users before and after).

---

### Task 1: Refuse run, roster and group writes

**Files:**
- Modify: `backend/mathion/api/current_run.py` (add `require_version_enabled`)
- Modify: `backend/mathion/api/runs.py` (`patch_run`, `delete_run`), `backend/mathion/api/run_roster.py` (patch, remove, batch, bulk delete, bulk move), `backend/mathion/api/groups.py` (`_locked_group`, create, patch, delete)
- Test: create `backend/tests/test_disabled_version_read_only.py`; modify `backend/tests/test_runs.py`, `backend/tests/test_run_roster.py`

**Interfaces:**
- Produces: `require_version_enabled(run: Run) -> None` in `api/current_run.py`: raises `HTTPException(403, "Run version is disabled")` when `run.version.is_disabled`. Callers call it right after `locked_run` (which re-reads the version under the enrolment lock), and `_locked_group` calls it itself; in bulk routes before the per-row savepoint loop; in `delete_run` before the mini-project lock loop.
- `_locked_group` calls `require_version_enabled` on the run `locked_run` returns, before it reads the group again.

- [ ] **Step 1: Write the failing tests** in `test_disabled_version_read_only.py`. A fixture builds a run with two groups, students and a published mini-project (`seed_run_with_published_mp`), adds a run file, a hand-in and one evaluation through the API, then sets `version.is_disabled = True` directly and commits. Task 2 reuses it. Parametrized test `test_run_writes_refused_on_disabled_version` over: `PATCH /api/runs/{id}` (title), `PATCH` and `DELETE /api/runs/{id}/students/{uid}`, bulk delete, bulk move, `POST /api/runs/{id}/groups`, `PATCH` and `DELETE /api/groups/{gid}`; each asserts `status_code == 403` and `detail == "Run version is disabled"` and that the row is unchanged. Separate tests: force `DELETE` of the main run after unpublishing, plain `DELETE` of an empty draft run on the same version, and a run teacher refused. `test_batch_add_creates_no_account_on_disabled_version`: count `User` rows, post a batch of two new emails, assert 403 and the same count. `test_allowed_on_disabled_version`: unpublish answers 200, add/remove run teacher answers 201/204, `GET` roster answers 200, `POST /api/runs/{id}/render` answers 200, a run-file and a submission download answer 200.
- [ ] **Step 2: Update existing tests.** `test_runs.py::test_extend_end_date_on_disabled_version_run_409` becomes `..._403` asserting 403 and the new detail. `test_run_roster.py::test_batch_savepoint_rolls_back_auto_group_on_failure` keeps its one row and gets that row's failure from `monkeypatch.setattr(run_roster, "enroll_user_in_run", ...)` raising `HTTPException(409)`, not from a disabled version; its rollback assertions stay.
- [ ] **Step 3: Run them, expect FAIL** — `cd backend && .venv/bin/pytest tests/test_disabled_version_read_only.py tests/test_runs.py tests/test_run_roster.py -q` → the new refusals fail (200/204/207 returned).
- [ ] **Step 4: Implement** `require_version_enabled` and the calls; remove `patch_run`'s old extend-on-disabled 409 branch; in batch add, call it before any account is created.
- [ ] **Step 5: Run again, expect PASS**, then the roster, groups and runs suites: `.venv/bin/pytest tests/test_run_roster*.py tests/test_groups.py tests/test_runs.py tests/test_concurrency_batch.py tests/test_concurrency_enrollment.py -q`.
- [ ] **Step 6: Review (Opus, then Codex) and commit** with the owner's OK: `fix(runs): a disabled version freezes its runs' roster, groups and settings`.

### Task 2: Refuse mini-project, run-file and grading writes

**Files:**
- Modify: `backend/mathion/api/current_run.py` (add `run_under_shared_lock`)
- Modify: `backend/mathion/api/mini_projects.py` (create, patch, delete, publish), `backend/mathion/api/run_assets.py` (upload, replace, delete), `backend/mathion/api/evaluations.py` (create, patch)
- Test: `backend/tests/test_disabled_version_read_only.py`; modify `backend/tests/test_concurrency_block_publish.py`, `backend/tests/test_concurrency_run_assets.py`

**Interfaces:**
- Consumes: `require_version_enabled` (Task 1).
- Produces: `run_under_shared_lock(db: Session, run: Run) -> Run` in `api/current_run.py`: takes `advisory_xact_lock_shared(db, LOCK_NS_ENROLLMENT, course_id)`, re-reads the version and the run with `populate_existing`, raises 404 "Run not found" if the run is gone, returns the fresh run. Each route then repeats its own access check on the fresh run and calls `require_version_enabled`. Place: first lock the route takes; in `create_evaluation` after reading the upload and before `db.add`; in upload and replace before any disk write.

- [ ] **Step 1: Write the failing tests.** Extend the parametrized test with: create, `PATCH`, `DELETE` and publish mini-project; upload, replace and delete run file; `POST /api/submissions/{sid}/evaluation` and `PATCH /api/evaluations/{eid}` (the Task 1 fixture's file, hand-in and evaluation). Each asserts 403, the exact detail, no new row and, for replace, the file on disk unchanged. Two-session races with `_race` from `tests/test_run_versions.py` (the `enrolment_locked` hook fires only for exclusive locks): `test_removed_teacher_refused_under_lock` (a teacher removed while their grade waits for the lock is refused 403/404 and nothing is written) and `test_write_waiting_on_disable_is_refused` (on an ended run, a grade and a mini-project patch that wait behind a disable get 403 and change nothing).
- [ ] **Step 2: Run, expect FAIL** (201/200/204 returned): `.venv/bin/pytest tests/test_disabled_version_read_only.py -q`.
- [ ] **Step 3: Implement** `run_under_shared_lock` and the calls.
- [ ] **Step 4: Update the concurrency tests** whose waiter now waits on the enrolment lock first (`test_concurrency_block_publish.py` around lines 81 and 138, `test_concurrency_run_assets.py` around lines 249 and 279): the expected interleavings name the enrolment lock (parameterize the shared waiter's namespace and key for both mini-project directions, keeping the student block-lock expectations); tests that create a mini-project while a run delete holds the enrolment lock exclusive expect the create to wait, then 404.
- [ ] **Step 5: Run, expect PASS:** `.venv/bin/pytest tests/test_disabled_version_read_only.py tests/test_mini_projects.py tests/test_run_assets.py tests/test_evaluations.py tests/test_concurrency_*.py -q`.
- [ ] **Step 6: Review (Opus, then Codex) and commit** with the owner's OK: `fix(runs): a disabled version freezes mini-projects, run files and grading`.

### Task 3: Drop student emails of a disabled version

**Files:**
- Modify: `backend/mathion/notifications/dispatcher.py` (`skip_reason`, its docstring)
- Test: `backend/tests/test_notifications_dispatcher.py`

**Interfaces:**
- Produces: in `skip_reason`, after the deadline branch and before the `COURSE_KINDS` check: for kinds `evaluation_received`, `mini_project_published`, `run_enrolled`, read `run_id` only if the payload is a dict and `type(run_id) is int`; load the run and its version with `populate_existing`; return `"version disabled"` when the version is disabled; return `None` when the run or version is missing or the payload is malformed.

- [ ] **Step 1: Write the failing tests:** `test_student_email_skipped_when_version_disabled` (queue an `evaluation_received` row, disable the version, run one dispatcher tick; the row's stored error is exactly `skipped: version disabled` and no mail is sent), the same for the other two kinds (parametrized), `test_teacher_email_not_skipped_on_disabled_version` (`run_teacher_assigned` still sends), `test_skip_check_tolerates_missing_run_and_bad_payload` (deleted run, `run_id: True`, list payload: no crash, existing paths decide).
- [ ] **Step 2: Run, expect FAIL:** `.venv/bin/pytest tests/test_notifications_dispatcher.py -q`.
- [ ] **Step 3: Implement** the branch and update the docstring in one short paragraph.
- [ ] **Step 4: Run, expect PASS**, plus `tests/test_deadline_emails*.py tests/test_mini_project_notifications.py`.
- [ ] **Step 5: Review (Opus, then Codex) and commit** with the owner's OK: `fix(emails): no student email for a run on a disabled version`.

### Task 4: Shared reason, banner and the version-first texts on Overview, Roster and Groups

**Files:**
- Create: `frontend/src/lib/runReasons.ts`
- Modify: `frontend/src/pages/runs/RunDetailPage.svelte`, `frontend/src/components/runs/RunOverviewTab.svelte`, `RunRosterTab.svelte`, `RunGroupsTab.svelte`, `RosterImportModal.svelte`, `frontend/src/pages/runs/RunListPage.svelte`
- Test: create `frontend/src/tests/runReasons.test.ts`; modify `RunDetailPage.svelte.test.ts`, `RunDetailPage.publish.svelte.test.ts` (old banner and Publish title, around lines 221 and 922), `RunOverviewTab.svelte.test.ts`, `RunOverviewTab.checklist.svelte.test.ts`, `RunRosterTab*.svelte.test.ts` as needed, `RunGroupsTab.svelte.test.ts`, `RunListPage.svelte.test.ts`

**Interfaces:**
- Produces in `lib/runReasons.ts`: `export const VERSION_OFF = "This run's course version is disabled."`; `export function isVersionOffError(e: unknown): boolean` — true for an `ApiError` with status 403 and detail `Run version is disabled`, or status 409 and detail `Cannot publish run on a disabled course version`.
- Produces: every tab takes a prop `versionIsDisabled: boolean` from `RunDetailPage` (some already have it) and a callback `onVersionOff: () => void`. `RunDetailPage` implements it by first setting a local `versionOff = true` (so `versionIsDisabled = pinned?.is_disabled === true || versionOff` turns true at once, even if the refetch fails), then refetching the versions. Every write catch on the page calls it on `isVersionOffError`. `versionOff` resets in `loadAll`, and a callback or refetch from an earlier run (checked by run id) is ignored. Task 4 wires the props only into the tabs it changes; Tasks 5 and 6 wire their own tabs, and every new prop is optional with a default, so `npm run check` passes after each task.

- [ ] **Step 1: Write the failing tests:** `runReasons.test.ts` for both error shapes and a plain 403 (false). `RunDetailPage`: the banner text for a teacher and for the main admin (with the editor link). Overview: settings and Delete disabled with `VERSION_OFF` as title; status line `Published — students have no access while the version is disabled.`; `trashTitle`, `lockText`, `publishTitle`, `footNote` and "Only while unpublished." give `VERSION_OFF`; the unpublish confirm reads `Their progress is kept.`; readiness hints "open Groups", "open Roster" and the publish-a-block hints are left out while "open Teachers" stays. Roster: add, import, empty-state links, group select, retry, remove and bulk actions disabled with the reason; "Publish this run before adding students" and the draft-roster move/remove line are left out. Groups: add, rename, delete disabled; a stale rename answering the 403 is caught in `saveRename` (`InlineName` swallows it today) and calls `onVersionOff`; the "Enable in Overview › Settings…" lines and the empty invitation left out. Run list: Delete disabled on a disabled version (`disabled={v?.is_disabled || status !== 'draft'}`) with the title `VERSION_OFF`; a 403 shows the server's words. Stale page: a write answering 403 `Run version is disabled` calls `onVersionOff`, the controls turn disabled at once even when the refetch fails, and the import dialog disables Import; a refusal arriving after navigating to another run changes nothing there.
- [ ] **Step 2: Run, expect FAIL:** `cd frontend && npm test -- runReasons RunDetailPage RunOverviewTab RunRosterTab RunGroupsTab RunListPage`.
- [ ] **Step 3: Implement.** One rule in each place: on a disabled version, the version reason wins and pointers to refused steps are left out.
- [ ] **Step 4: Run, expect PASS**, then the full `npm test` and `npm run check`.
- [ ] **Step 5: Browser pass** (Overview, Roster, Groups, run list on a disabled version, as teacher and main admin) and the style gate; review (Opus, then Codex); commit with the owner's OK: `feat(runs): runs of a disabled version are read-only on the run page`.

### Task 5: Grading side panel and Run files

**Files:**
- Modify: `frontend/src/components/runs/DashboardSidePanel.svelte`, `RunSubmissionTab.svelte`, `RunProgressTab.svelte`, `RunAssetsTab.svelte`
- Test: `DashboardSidePanel.svelte.test.ts`, `RunAssetsTab.svelte.test.ts`

**Interfaces:**
- Consumes: `VERSION_OFF`, `isVersionOffError`, the `versionIsDisabled` / `onVersionOff` props (Task 4).
- Produces: `DashboardSidePanel` prop `versionIsDisabled: boolean` (default false), separate from `canWrite`: the form and Edit stay visible, disabled, titled `VERSION_OFF`.

- [ ] **Step 1: Write the failing tests:** side panel with an existing evaluation shows Edit disabled with the reason, and the new-evaluation form disabled, not hidden; a save answering the 403 calls `onVersionOff` and disables the form. Run files: write buttons use `VERSION_OFF` from the shared module; the empty-list upload invitation is left out; upload, replace and force delete answering the 403 show the server's words (not "You no longer have permission…") and calls `onVersionOff`; a bulk delete stops after the first such 403.
- [ ] **Step 2: Run, expect FAIL:** `npm test -- DashboardSidePanel RunAssetsTab`.
- [ ] **Step 3: Implement**, passing the flag from `RunDetailPage` through Submissions and Progress to the panel.
- [ ] **Step 4: Run, expect PASS**, then the full `npm test`.
- [ ] **Step 5: Browser pass** (grade attempt on a disabled version, Run files) and the style gate; review (Opus, then Codex); commit with the owner's OK: `feat(runs): grading and run files are read-only on a disabled version`.

### Task 6: Mini-projects tab and the read-only View

**Files:**
- Modify: `frontend/src/components/runs/RunMiniProjectsTab.svelte`, `MiniProjectModal.svelte`, `frontend/src/components/editor/MarkdownEditor.svelte`, `frontend/src/components/editor/AssetSidebar.svelte`, `RunAssetsTab.svelte` (Edit shortcut)
- Test: `RunMiniProjectsTab.svelte.test.ts`, `MiniProjectModal.box.svelte.test.ts`, `MiniProjectModal.teacher-gating.svelte.test.ts`, `MiniProjectModal.publish.svelte.test.ts` (around lines 386-410: Publish confirm and precondition bullet), `MarkdownEditor.svelte.test.ts`, `AssetSidebar.svelte.test.ts`, `textAction.test.ts`, `RunAssetsTab.svelte.test.ts`

**Interfaces:**
- Consumes: Task 4's constant and props.
- Produces: `MarkdownEditor` optional props `fallbackHtml?: string` (shown in place of the render error) and `onRefused?: (e: unknown) => void` (called by upload when it fails); `AssetSidebar` optional `onRefused?: (e: unknown) => void` (called by delete when it fails). `MiniProjectModal` prop `view: boolean`, fixed at open: read-only layout. An open edit dialog switches to its frozen layout when `versionIsDisabled` turns true or a write answers the 403.

- [ ] **Step 1: Write the failing tests:** on a disabled version every row's pencil (a row with submissions included) is enabled, labelled `View …`, and opens the dialog headed `View — Block n` with the rendered assignment, disabled dates, and no precondition box, Save, Discard or Publish; "+ New" and Delete (plain and forced) disabled with the reason, and both deletes answering the 403 call `onVersionOff`; the empty-list "create" invitation left out; the "Enable on Overview" / "Publish on Overview" banners left out, the title order puts the version first, "See Overview" reads `Enable it in the course editor` for the main admin. `MarkdownEditor` in `readOnly` with `fallbackHtml` shows that HTML when the render call fails. A stale edit dialog: after a save answering the 403 the editor switches to source mode (from Preview too), the textarea is read-only and still holds the unsaved text, no sidebar, dates disabled, no box, Save, Discard or Publish. Upload and asset delete answering the 403 call `onRefused`, and `MiniProjectModal` shows the server's words in its `serverError` banner (the sidebar is gone in the frozen layout). Run files' Edit shortcut reads `View` and opens the read-only dialog.
- [ ] **Step 2: Run, expect FAIL:** `npm test -- RunMiniProjectsTab MiniProjectModal MarkdownEditor AssetSidebar textAction RunAssetsTab`.
- [ ] **Step 3: Implement** (`editReason` and the `pendingEditTarget` effect no longer disable for the version; the read-only layout is `readOnly` + `fallbackHtml={initial?.assignment_html}`; `view` defaults to false so existing mounts are unchanged; the frozen layout is `frozen` + `noAssets` with source mode forced).
- [ ] **Step 4: Run, expect PASS**, then the full `npm test`.
- [ ] **Step 5: Browser pass** (View on a locked row, from the tab and from Run files; a stale open edit dialog) and the style gate; review (Opus, then Codex); commit with the owner's OK: `feat(runs): teachers can view a mini-project on a disabled version`.

### Task 7: Disable confirm, docs and the backlog item

**Files:**
- Modify: `frontend/src/lib/disableImpact.ts`; tests `disableImpact.test.ts`, `VersionsPage.slots.svelte.test.ts`
- Modify: `docs/superpowers/specs/2026-04-19-mathion-platform-design.md` (one note under "Access lockout" pointing to the new design)
- Create: `docs/release-notes/read-only-runs.md`
- Delete: `docs/backlog/teachers-keep-access-to-disabled-version.md` (`git rm`)

- [ ] **Step 1: Write the failing tests** with the spec's exact strings: all ended (2 runs, 34 students): `This will suspend access for 34 students. Its 2 runs have ended. Teachers can still read them but can no longer grade or change them. Disable version 3?`; one ended run: `… Its 1 run has ended. Teachers can still read it but can no longer grade or change it. Disable version 3?`; not all ended (3 runs): `… It has 3 runs. Teachers can still read them but can no longer grade or change them. Disable version 3?`; no students, 2 runs: `No students use version 3. It has 2 runs. Teachers can still read them but can no longer grade or change them. Disable it?`; no students, 1 run: `No students use version 3. It has 1 run. Teachers can still read it but can no longer grade or change it. Disable it?`; no runs: unchanged.
- [ ] **Step 2: Run, expect FAIL:** `npm test -- disableImpact VersionsPage.slots`.
- [ ] **Step 3: Implement** `disableWarning`; write the April note and the release note (plain words: what teachers can and cannot do on a disabled version; keep it enabled until grading is done); `git rm` the backlog item.
- [ ] **Step 4: Run, expect PASS**, then the full `npm test` and the full backend suite.
- [ ] **Step 5: Review (Opus alone for the docs, Opus then Codex for the code) and commit** with the owner's OK: `docs: read-only runs on a disabled version`.

### Final: whole-branch review

Opus at high effort, then Codex at high, on `main..HEAD`; fix Critical and Important; full backend suite and `npm test` green; then ask the owner about merging into local main.
