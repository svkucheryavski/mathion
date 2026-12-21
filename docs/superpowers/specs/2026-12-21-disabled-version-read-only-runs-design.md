# Read-only runs on a disabled version

Closes the backlog item `teachers-keep-access-to-disabled-version`.

## Why

Disabling a version locks its students out, but its teachers keep full access to the run pages. They can
still grade (the student gets a "New evaluation" email for a course they cannot open), change grades
without any email, move or remove students, change groups, move a soft deadline (which recomputes "late"
on old submissions) and replace run files. The April design said a disabled version suspends teachers
too; D81 (October) kept teacher reads on purpose. The owner chose the middle (Codex's recommendation,
2026-12-21): teachers keep every page to look back, but nothing that reaches students or changes their
records goes through. To grade late, keep the version enabled until grading is done.

## Approaches

- A. The server refuses writes; the run page only shows its banner, so a click ends in a refusal.
- **B. (chosen)** The server refuses writes, and the run page shows a read-only banner and greys out
  every write button with a reason, the way the editor does.
- C. The server refuses writes, and the run page hides the write buttons.

B, because admins already see disabled buttons with a reason in the editor, and nobody is surprised by
a refusal.

## The server

On a disabled version these writes answer 403 "Run version is disabled" (the words `roster_ops` already
uses), for everyone, admins and superusers included. To change anything, the main admin enables the
version.

| Area | Routes |
|---|---|
| Run | `PATCH /api/runs/{id}`, `DELETE /api/runs/{id}` (plain and `force`) |
| Roster | `PATCH` and `DELETE /api/runs/{id}/students/{uid}`, batch add, bulk delete, bulk move |
| Groups | `POST /api/runs/{id}/groups`, `PATCH` and `DELETE /api/groups/{id}` |
| Mini-projects | create, `PATCH`, `DELETE`, publish |
| Run files | upload, replace, delete |
| Grading | `POST /api/submissions/{sid}/evaluation`, `PATCH /api/evaluations/{eid}` |

Changes to today's answers: extending a run now answers 403 instead of 409 (its old branch goes); batch add
refuses the whole call with 403 before it creates any account (today it creates accounts, then refuses per
row with 207). Adding one student, publishing a run and student hand-ins are already refused and stay so.
An unpublished future run on a disabled version is frozen too: set it up after enabling the version.

Still allowed: every read and download, unpublishing a run (it only removes access and keeps records),
adding and removing its teachers, and the text preview (`POST /api/runs/{id}/render`).

**Where the check goes (so a write and a disable cannot cross, and nothing deadlocks).** Disable and enable
take the course's enrolment lock (`lock_enrolments`) exclusive first and update the version row last.

- Routes that call `locked_run` / `_locked_group` (run, roster, groups): check after that call, on the
  version object it re-reads (`_locked_group` discards the run it gets back, so it returns it or the
  check reads `run.version` after it); in the bulk routes, before the per-row savepoint loop.
- Routes that do not take the enrolment lock (mini-projects, run files, grading): take it shared first
  (`advisory_xact_lock_shared(ENROLLMENT, course_id)`, as `create_submission` does), before any
  mini-project or block lock; then re-read the run and its version with `populate_existing` (404 if the
  run is gone), repeat the access check (a teacher removed meanwhile is refused), and check. In
  `create_evaluation` this comes after reading the upload and before `db.add`; in run-file upload and
  replace, before anything is written to disk.
- No row lock on the version (`FOR SHARE` would deadlock with block unpublish and stall author saves).
- Side effect, accepted: grading, mini-project saves and run-file writes now wait behind anything that
  holds the course's enrolment lock exclusive (a big batch add, a block unpublish), as hand-ins already do.
- Existing concurrency tests that expect the old order (`test_concurrency_block_publish.py`,
  `test_concurrency_run_assets.py`) get their interleavings updated.

## Emails

At send time the dispatcher (reading the run's version with `populate_existing`, since one session serves
the whole batch) skips `evaluation_received`, `mini_project_published` and `run_enrolled` when
the payload's run is on a disabled version (skip reason "version disabled"). These are the only student
kinds besides the deadline emails, which already skip a disabled version, and all carry `run_id`. The cutoff
is the dispatcher's check: a disable that commits between the check and the send still lets that one email
out. A run or version that no longer exists gives no skip reason, so the existing "referent missing" path
handles it. The check sits before the course-email branch and reads `run_id` only from a dict payload holding an int
(`type(x) is int`, so not a bool); anything else gives no
skip reason and is left to the existing paths (a missing `run_id` already fails rendering). Re-enabling does not bring back skipped emails. Teacher emails are unchanged. The docstring of
`skip_reason` is updated.

## The run page

The run page knows from its version list (`pinned.is_disabled`, which teachers can read too). It passes
the flag to every tab that writes.

- Banner, for everyone: "This run's course version is disabled: its settings, students, groups,
  mini-projects, files and grades are read-only until the main admin enables it again." The main admin's
  banner ends "… until you enable it in the course editor." with "course editor" linking to the editor.
- Every write control stays visible and is disabled, with the reason "This run's course version is
  disabled." (the words the Mini-projects and Run files tabs already use, now one shared constant):
  - Overview: the run's settings and Delete; the run list's Delete too.
  - Roster: add, import (also the empty roster's "add" and "import" links), the group select per
    student, retry, remove, and the bulk actions.
  - Groups: add, rename, delete.
  - Mini-projects: "+ New" and Delete, plain and forced, are disabled. Every row's pencil, locked rows with
    submissions included, opens the mini-project read-only, so teachers can still read the assignment
    (today the pencil is disabled outright). The pencil glyph stays; its label, the dialog heading and
    Run files' "Edit" link read "View". Read-only means: the assignment through `MarkdownEditor`'s
    existing `readOnly` (rendered via `/api/runs/{id}/render`), no tabs, sidebar or upload. A new optional
    `MarkdownEditor` prop `fallbackHtml` is shown in place of the error when rendering fails (e.g. a
    referenced file was force-deleted); `MiniProjectModal` passes the saved `assignment_html` into it.
    Also the dates disabled, and no precondition box, Save, Discard or Publish. `editReason` and the
    `pendingEditTarget` effect change to match. View or edit is fixed when the dialog opens.
  - Run files: its write buttons (already disabled today); its Edit shortcut opens the same read-only view.
  - Grading: wherever the side panel opens, its Edit button and its form stay visible but disabled (not
    hidden, as `canWrite=false` would do); `RunDetailPage` passes the flag down.
- **The version comes first.** On a disabled version, wherever a control's reason or a hint would name
  another cause, or suggest a step that would make a refused change possible (publish, unpublish to edit,
  enable groups, fix the checks, "+ New", upload), the version reason replaces it and the pointer is left
  out. Pointers to allowed actions stay (open Teachers, the version row's "Re-enable it in the course
  editor"). Known places: Overview's `trashTitle`, `lockText`, `publishTitle` (the teacher check comes
  first today), `footNote` and "Only while unpublished."; the readiness hints "open Groups" and "open
  Roster", and "Publish its first block in the course editor" / "Ask the main admin to publish a
  block"; Groups' "Enable in Overview › Settings…" lines; Mini-projects' title order (`!runGroupsEnabled`
  before the version) and its "Enable on Overview" / "Publish on Overview" banners; the Roster's "Publish
  this run before adding students" with its button and the draft-roster line about moving or removing
  students; the empty Groups, Mini-projects and Run files invitations; the run list's Delete title.
- Changed texts: Overview's "Published — students have access." reads "Published — students have no
  access while the version is disabled."; the unpublish confirm's "Students lose access immediately;
  their progress is kept." reads "Their progress is kept."; the main admin's "See Overview" on
  Mini-projects reads "Enable it in the course editor", linking to the editor.
- A page opened before the disable: a 403 "Run version is disabled" from any write refetches the versions,
  so the banner and the disabled controls appear, and shows the server's words (Run files' delete no
  longer reads every 403 as lost permission). Publishing answers 409 "Cannot publish run on a disabled
  course version", which refetches the versions too. An open dialog turns its write controls off on that
  answer, or when the flag turns true, at once: roster import disables Import; an open mini-project edit
  dialog keeps its text in a read-only textarea (`frozen` plus `noAssets`, so unsaved text can still be
  copied), its dates disabled, and no precondition box, Save, Discard or Publish. The editor's own upload
  and delete pass that answer up through new optional callback props on `MarkdownEditor` and
  `AssetSidebar` (the version editor shares them, so they stay optional). A bulk file delete stops at the
  first one. The run list's Delete, outside
  the run page, shows the server's words.
- Unpublish, Teachers and the Progress note "Coverage data reflects last-known state." stay as they are.

## The disable confirm

The teacher sentence is added after the existing ones whenever the version has runs, with or without
students:

- All runs ended: "This will suspend access for 34 students. Its 2 runs have ended. Teachers can still
  read them but can no longer grade or change them. Disable version 3?" With one run: "Its 1 run has
  ended. Teachers can still read it but can no longer grade or change it."
- Not all ended: "… It has 3 runs. Teachers can still read them …"; with one run "It has 1 run. Teachers
  can still read it …".
- Runs but no students: "No students use version 3. It has 2 runs. Teachers can still read them but can
  no longer grade or change them. Disable it?" (singular as above).
- No runs: unchanged.

The impact answer gains nothing.

Existing tests that change: the confirm strings (`disableImpact.test.ts`, `VersionsPage.slots.svelte.test.ts`);
extend on a disabled version, 409 → 403 (`test_runs.py`); `test_batch_savepoint_rolls_back_auto_group_on_failure`
in `test_run_roster.py`, which used a disabled version as its per-row failure and needs another (for
example a patched `enroll_user_in_run`); every run-page test that asserts a changed text or control
(RunDetailPage, RunOverviewTab, RunMiniProjectsTab, MiniProjectModal box and teacher-gating, RunListPage's
Delete title, RunAssetsTab's 403 force-delete toast, textAction's "See Overview"). New tests cover at least:
the View from both entry points on a locked row, View when rendering fails, a stale edit dialog on a 403,
and the 403 passed up by the editor's upload and delete.

## Not in this change

- Blocking teachers' pages entirely (the April wording); the April design gets a note pointing here.
- Disabling a version with a running published run stays refused.
- Students' own progress (tracking, quiz answers) that lands in the instant a disable commits: it is the
  student's work, not a teacher's change. Likewise an admin who is also enrolled keeps recording their own
  progress (today's admin exemption in `student.py`): it changes no other student's record.

## Left to the builder

The helper's shape, the tests (each refused route on a disabled version, each allowed one still working,
batch add creating no account, the dispatcher skip and its missing-run case, a write racing a disable),
whether `RosterImportModal` shows a whole-call 403 well, and the component wiring of the disabled state.
