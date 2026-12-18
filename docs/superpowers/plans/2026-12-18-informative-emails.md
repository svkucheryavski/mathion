# More Informative Notification Emails Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The six notification emails say who did it, which course and run, and quote every name.

**Architecture:** Each place that queues an email adds `actor_id` (the signed-in person) to the row's JSON
payload. At send time the dispatcher's `_build_render_context` loads the actor's name, the run's teacher
names and the evaluation's current result into `RenderContext`; the templates stay pure functions of it.

**Tech Stack:** FastAPI, SQLAlchemy, Postgres, pytest (`backend/.venv/bin/pytest`).

**Spec:** `docs/superpowers/specs/2026-12-18-informative-emails-design.md`

## Global Constraints

- No database migration, no new dependency, no new email kind.
- Never show an email address in place of a name; a blank or whitespace name counts as no name.
- Names are read at send time, never stored as text in the payload.
- Course, run and mini-project names in straight double quotes `"…"`, in subject and body.
- Dates: `1 Feb – 30 Jun 2027` (en dash with spaces); `1 Sep 2026 – 30 Jun 2027` when the years differ;
  English month abbreviations from a fixed list, not `%b` (locale).
- Result words: accepted → Accepted, minor_revision → Minor revision, major_revision → Major revision,
  rejected → Rejected; an unknown value shows raw.
- Code comments: one short line. Branch `feat/informative-emails`, local; commits end with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`; the owner OKs each commit.

## Review Focus

1. A row queued before this change (no `actor_id`) must still send, without the "by" part.
2. An `actor_id` whose user was deleted must not raise `LookupError` (the row would fail for good).
3. A teacher list where some or all teachers have no name: leave those out; no line when none has one.
4. "Other teachers" when the recipient is the only teacher: no line.
5. A course or run name with an emoji or non-ASCII letters still builds a valid message (subject header).

---

### Task 1: Templates read the new context

**Files:**
- Modify: `backend/mathion/notifications/templates.py` (RenderContext, the six template functions)
- Test: `backend/tests/test_notifications_templates.py`; update old-text asserts in
  `test_notifications_dispatcher.py`, `test_notifications_co_admin.py`, `test_notifications_triggers.py`,
  `test_access_control.py`, `test_concurrency_enrollment.py`, `test_student.py`, `conftest.py` where they pin
  the old subject or body.

**Interfaces:**
- Produces: `RenderContext` gains `actor_name: Optional[str] = None`, `teacher_names: list[str]`
  (`field(default_factory=list)`, the run's teachers other than the recipient, left out by user id in the
  dispatcher, in assignment order), `result: Optional[str] = None`.
  Helpers `_course_name(ctx) -> str` (from `ctx.course` or `ctx.run.version.course`),
  `_run_dates(run) -> str`, `_result_label(result: str) -> str`.

- [ ] **Step 1: Write the failing tests** in `test_notifications_templates.py` (as committed): one per
  email for the spec table's sentences and the no-actor sentences, `_run_dates` in one year and across years,
  all four result labels, a blank actor in all six kinds, blank teacher names, the block title and
  "Untitled block", a subject name with a line break, and a non-ASCII name parsed back from the message.

- [ ] **Step 2: Run and see them fail.**
  Run: `cd backend && .venv/bin/pytest tests/test_notifications_templates.py -q`
  Expected: FAIL (unexpected keyword `actor_name`, old subjects).

- [ ] **Step 3: Implement** the fields, helpers and six bodies in `templates.py` exactly as the spec's table
  and the no-actor sentences say. Keep greeting, link line and sign-off. Strip each name; skip blank ones.

- [ ] **Step 4: Update the old-text asserts** in the other test files listed above to the new text.

- [ ] **Step 5: Run** `cd backend && .venv/bin/pytest tests/ -q -k "notif or template or co_admin or enrol or access_control or student"`
  Expected: PASS.

- [ ] **Step 6: Commit** (owner OK first) `feat(email): emails name the course, the run and who did it`.

### Task 2: Record the actor and load names at send time

**Files:**
- Modify: `backend/mathion/api/roster_ops.py` (`enroll_user_in_run` gains `actor_id: int | None`),
  `backend/mathion/api/run_roster.py` (both add routes pass `user.id`),
  `backend/mathion/api/run_teachers.py:45`, `backend/mathion/api/evaluations.py:148`,
  `backend/mathion/course_admin_email.py` (`queue(..., actor_id: int | None)` puts it in the payload),
  `backend/mathion/api/course_admins.py:84`, `backend/mathion/api/superuser_courses.py` (`_assigned` passes `_user.id`),
  `backend/mathion/notifications/dispatcher.py` (`_build_render_context`).
- Not changed: `api/submissions.py` auto-accept and `api/mini_projects.py` publish record no actor.
- Test: `backend/tests/test_notifications_triggers.py`, `test_run_teachers.py`, `test_notifications_co_admin.py`,
  `test_mini_project_notifications.py`, `test_notifications_dispatcher.py`.

**Interfaces:**
- Consumes: Task 1's `RenderContext.actor_name`, `teacher_names`, `result`.
- Produces: payload key `"actor_id"` (int) on run_enrolled, run_teacher_assigned, evaluation_received
  (manual), course_admin_assigned and course_co_admin_added rows.

- [ ] **Step 1: Write the failing tests.**
  - Each queue site: the row's `payload["actor_id"]` equals the acting user's id (enrol single and batch,
    teacher add, manual evaluation, co-admin add, superuser admin assign and create-with-admin).
  - Auto-accepted resubmission row has no `"actor_id"`.
  - Dispatcher: a run_enrolled row with an `actor_id` renders "Anna Berg enrolled you in" and
    "Your teachers: …" from real RunTeacher rows; a row without `actor_id` renders without "by";
    a row whose `actor_id` user was deleted sends (status sent, no error) without "by";
    an evaluation row renders the evaluation's current result after a PATCH changed it;
    a run_teacher_assigned row whose recipient is one of the run's teachers does not list them under
    "Other teachers:"; a row whose `actor_id` is the recipient renders the no-actor sentence.
- [ ] **Step 2: Run them; expected FAIL** (`KeyError: 'actor_id'`, old sentences).
- [ ] **Step 3: Implement.** In `_build_render_context`: `actor = db.get(User, payload.get("actor_id"))`
  when the key is present and differs from `row.user_id` (None tolerated; acting on oneself gives no name);
  teacher names from `RunTeacher` joined to `User` for the run, ordered by `RunTeacher.id`, leaving out
  `RunTeacher.user_id == row.user_id` and disabled accounts, read only for run_enrolled and run_teacher_assigned; result from `db.get(Evaluation, payload["evaluation_id"])`, falling back to
  `payload.get("result")`. Course kinds get `actor_name` only.
- [ ] **Step 4: Run the whole backend suite** (one pytest at a time):
  `cd backend && .venv/bin/pytest -q -x > ../.superpowers/sdd/2026-12-18-informative-emails/pytest.log 2>&1; tail -3 …`
  Expected: all pass.
- [ ] **Step 5: Real email check.** With the dev backend on 127.0.0.1 and the file mailer, on a scratch
  course (owner OK first): enrol a student, add a teacher, evaluate, publish a mini-project, add a co-admin;
  read the `.eml` files and confirm the six texts.
- [ ] **Step 6: Commit** (owner OK first) `feat(email): record who acted, read names when the email goes`,
  with `git rm docs/backlog/informative-notification-emails.md`.
