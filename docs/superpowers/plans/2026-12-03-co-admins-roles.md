# Co-admins, part 1: roles — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A course has one main admin and any number of co-admins. Co-admins write and publish the course;
only the main admin manages co-admins and runs, and archives, reverts, disables, enables or deletes a version.

**Architecture:** `course_admins` gains `role` (`main` or `co`). "May author" stays `require_course_admin`
and accepts both roles. A new `require_main_admin` guards the main-only actions, and the three run checks
in `api/authz.py` count the main row only. A new router, `api/course_admins.py`, lists and manages
co-admins. The browser gets `is_main_admin` next to `is_admin` and greys or drops main-only controls.

**Tech Stack:** FastAPI + SQLAlchemy + PostgreSQL + Alembic (pytest); Svelte 5 runes + TypeScript (vitest +
jsdom); `frontend/scripts/visual-refresh-gate.sh`.

**Spec:** `docs/superpowers/specs/2026-12-03-co-admins-design.md`: Goals, Anti-goals, Constraints and
Part 1 (R1 to R5). Part 2 (overwrite protection) is a second plan, written after this one is executed, on
the same branch. The branch is merged only when both are done.

## Global Constraints

- Branch `feat/co-admins`, local. No push, no merge into main before Part 2 is done.
- No new dependencies, backend or frontend. Svelte 5 runes only. PostgreSQL only.
- Component tests use `mount` / `unmount` / `flushSync` from `svelte`, not `@testing-library/svelte`.
- Code comments: one short plain line.
- App CSS keeps the app's units: px, as the sibling components use and the gate pins (it forbids rem font
  sizes in the editor). The em/rem rule is the website's, not the app's.
- Every CSS rule or pinned markup line this plan adds or changes is added or changed in
  `frontend/scripts/visual-refresh-gate.sh` in the same task, and `EXPECTED_CHECKS` is bumped to match.
- Everything opens in the same tab; the Course admins list is a modal dialog.
- Every main-admin-only action is refused by the server for a co-admin, and has a test that shows it.
- A co-admin reaches no run data and no student data by any route, unless they are a teacher of that run.
- A course with one admin behaves as today. Existing tests change only where a task names them, with one
  standing exception in the frontend (next line).
- Frontend fixtures, in both directions: a fixture that means "admin" by `is_admin: true` also gets
  `is_main_admin: true`; an override that means "teacher" by `is_admin: false` also sets
  `is_main_admin: false`. A typed fixture that a new required field breaks gets that field. `npm run
  check` does not see untyped mocks and casts, so each frontend task runs the **whole** frontend suite.
- Exact strings (spec): `Only the main admin can do this` · `You don't have access to this course's runs.` ·
  `You don't have access to this run.` (owner 2026-12-04, Task 9) · `No main admin` · `This account was deleted` · `Course admins` · `Add co-admin` · `CO-ADMIN` ·
  `+ N co-admins` · `Its co-admins keep their access.` and, for one, `Its co-admin keeps their access.`
  (owner 2026-12-04, Task 11) · email subject `You are now a co-admin of <course name>`. At most 20
  co-admins per course.
- Backend tests: `cd backend && .venv/bin/python -m pytest -q -x -p no:cacheprovider <files>`; never two
  test runs at once. Always the `.venv` interpreter.
- Frontend tests: `cd frontend && npm test` (whole suite) and `npm run check`. Green means exit 0 and no
  `Errors` or `Unhandled` line in the output.
- Gate: `zsh frontend/scripts/visual-refresh-gate.sh` (ALL PASS).
- Each task: the owner's review loop on the uncommitted diff, fixes, re-review until clean, then the
  commit, then the owner's OK before the next task. Commit messages end with the session's
  `Co-Authored-By` trailer.
- Dev servers bind to 127.0.0.1 only. Work stays inside the repository directory.
- Line numbers are as of commit `ffeaebbf`. A later task finds its place by the function or component
  name when an earlier task has moved the lines.
- Not in this plan: the third condition on discarding an unfinished import (whole-version number still 0,
  spec R2). It needs Part 2's numbers and is built and tested there.

## Calls made in this plan (for the owner to check)

1. **Two refusal sentences.** A co-admin who tries a main-only action gets `Only the main admin can do
   this`. A person with no admin row at all keeps today's `Course admin access required`.
2. **Hints on the run screens** that send a teacher to "a course admin" say "the main admin" instead
   (Task 9 lists them): a co-admin is a course admin and cannot do those things.
3. **The superuser's Courses page uses the same hover list as the Users page** for the co-admins' names.
   That list's code lives inside the Users page today, so Task 10 moves it into shared code without
   changing how it behaves. The cheaper alternative, not chosen: no hover list, and the names shown
   read-only in the row's Edit dialog.
4. **Disabling an account that is a co-admin** names those courses in the confirm ("is a co-admin of …"),
   as it names a main admin's courses today.
5. **The dialog's small behaviours** (focus after add and remove, what is disabled during a request, what
   a refusal does) are fixed in Task 8.
6. **The new dialog's CSS is in px**, like every other part of the app; the em/rem rule of 30 November was
   given for the website. The app's style check refuses rem font sizes in the editor.
7. **Roles add up** (found by Codex's check of the design; spec R2, rev 2). A co-admin who is also a
   student in a run keeps a student's own view of that run. A co-admin who teaches run A gets what any
   teacher of run A gets, including today's refusal that names the other run when the student they add is
   already active there. Neither is changed here; Task 2 has a test that such a person gets, on every run
   route, exactly the answer the run's student gets.

## Review Focus

1. **Promotion.** The superuser makes a course's co-admin its main admin. Expected: no server error, no
   "This account was deleted", exactly one row for that person (role `main`), the previous main admin has
   no row, the other co-admins are untouched (Task 6).
2. **A co-admin who teaches run A.** Expected: exactly a teacher's rights on A (no publish, unpublish,
   delete, add or remove teacher, forced delete; a teacher's own deletes still work) and nothing on run B
   of the same course (Task 2).
3. **One person, two roles.** Co-admin of course A, main admin of course B. Expected: Teaching lists B's
   runs only, `GET /api/courses/{A}/runs` is refused, the header shows Teaching (Tasks 2 and 5).
4. **Removed while an email waits.** A co-admin is removed, or promoted, before their queued email is sent.
   Expected: the email is skipped with "no longer co-admin" (Task 4).
5. **A main admin replaced a moment earlier.** Expected: their add or remove of a co-admin is refused,
   because the course row lock is taken before the main-admin check (Task 4).

---

### Task 1: The role column

**Files:**
- Create: `backend/alembic/versions/b3f7c1a9e5d2_course_admin_roles.py` (revises `308aba5de73e`)
- Modify: `backend/mathion/models.py:23-35`
- Modify: `docs/superpowers/specs/2026-12-03-co-admins-design.md:3` (status: approved by the owner 2026-12-03)
- Test: `backend/tests/test_course_admin_roles_data.py`

**Interfaces:**
- Produces, in `mathion.models`: `ROLE_MAIN = "main"`, `ROLE_CO = "co"`;
  `CourseAdmin.role: Mapped[str]` (`String(8)`, not null, `server_default="main"`, no Python default).
- Produces, in the database and in the model's `__table_args__`, identically: check
  `ck_course_admins_role` (`role IN ('main','co')`); unique constraint `uq_course_admins_course_user` on
  `(course_id, user_id)`; partial unique index `uq_course_admins_one_main` on `(course_id) WHERE role =
  'main'` (in the model: `postgresql_where=text("role = 'main'")`). `uq_course_admins_course_id` is dropped.

- [ ] **Step 1: Write the failing tests.** Follow `backend/tests/test_migration_one_admin_last_seen.py`
  for the migration helper (`BEFORE = "308aba5de73e"`), including `db.close()` before Alembic runs (an open
  session makes `ALTER TABLE` wait). The file has its own `course` fixture (one `Course` row, no admin).

```python
def test_existing_rows_become_main(db):            # two courses, one admin each, seeded at BEFORE
    assert {a.role for a in db.query(CourseAdmin)} == {"main"}

def test_row_without_role_is_main(db, course, make_user):
    row = CourseAdmin(course_id=course.id, user_id=make_user().id); db.add(row); db.commit(); db.refresh(row)
    assert row.role == ROLE_MAIN

def test_second_main_is_refused(db, course, make_user): ...      # IntegrityError on commit
def test_person_twice_is_refused(db, course, make_user): ...     # main + co for one user: IntegrityError
def test_unknown_role_is_refused(db, course, make_user): ...     # role="x": IntegrityError
def test_many_co_admins(db, course, make_user): ...              # 1 main + 3 co commit; 4 rows

def test_model_names_the_same_keys():
    # Alembic's comparison ignores an index's WHERE and every CHECK, so the model is checked here
    args = {getattr(a, "name", None): a for a in CourseAdmin.__table_args__}
    assert set(args) == {"ck_course_admins_role", "uq_course_admins_course_user", "uq_course_admins_one_main"}
    assert "role = 'main'" in str(args["uq_course_admins_one_main"].dialect_options["postgresql"]["where"])

def test_downgrade_removes_co_rows(db):
    # at head: one main + one co; downgrade to BEFORE; one row left and the old key is back
    # the upgrade back to head sits in a `finally`, so a failed assertion leaves the schema whole
    assert conn.execute(text("SELECT count(*) FROM course_admins")).scalar() == 1
```

- [ ] **Step 2: Run them.** `pytest tests/test_course_admin_roles_data.py`. Expected: FAIL (no `role`).
- [ ] **Step 3: Write the migration.** Upgrade: add `role` with the server default, the check, drop
  `uq_course_admins_course_id`, create the two new keys. Downgrade: delete the `co` rows, printing one
  flushed ASCII line each as `d5b1e7a3c9f4` does for the rows it removes
  (`co-admins: removed <email> as co-admin of <slug> (course_admins id=<id>)`); drop the new keys, the
  check and the column; create `uq_course_admins_course_id` again.
- [ ] **Step 4: Change the model** to the same shape (constants, column, `__table_args__`); replace the D6
  comment with one line saying one main admin and any number of co-admins.
- [ ] **Step 5: Run** the new file, then `tests/test_pg_schema_gates.py tests/test_migration_one_admin_last_seen.py
  tests/test_alembic_env.py tests/test_superuser_courses.py`. Expected: PASS (`test_no_schema_drift`
  compares the model with the migration). The seed scripts under `backend/scripts/` add rows without a
  role and need no change.
- [ ] **Step 6: Commit.** `feat(roles): course admins get a role, main or co`

---

### Task 2: Run access

The largest task: one fixture over about ten tables, a table of 53 requests, and the checks themselves.

**Files:**
- Modify: `backend/mathion/api/authz.py`
- Modify: `backend/mathion/api/runs.py:48,69` (create a run, list a course's runs)
- Modify: `backend/mathion/api/enrollment.py:85,110,142,163`
- Modify: `backend/mathion/api/mini_projects.py:286` (forced delete)
- Modify: `backend/mathion/api/teaching.py:45`, `backend/mathion/api/run_assets.py:265`
- Modify: `backend/tests/conftest.py` (two fixtures)
- Test: `backend/tests/test_co_admin_run_access.py`

**Interfaces:**
- Consumes: `ROLE_MAIN`, `ROLE_CO`, `CourseAdmin.role` (Task 1).
- Produces, in `mathion.api.authz`:
  - `MAIN_ADMIN_ONLY = "Only the main admin can do this"`
  - `is_main_admin(db: Session, user, course_id: int) -> bool` (true for a superuser or the `main` row)
  - `require_main_admin(db: Session, user, course_id: int) -> None`: passes for a superuser or the main
    admin; 403 `MAIN_ADMIN_ONLY` for a co-admin; 403 `Course admin access required` (today's sentence) for
    a person with no admin row.
  - `main_admin_course_ids(user_id: int) -> Select` (course ids where the user holds the main row)
  - Same names, new meaning: `require_course_admin_for_run` calls `require_main_admin`;
    `require_run_admin_or_teacher` and `is_run_admin_or_teacher` accept a superuser, the main admin, or a
    teacher of that run. Their callers do not change. `require_course_admin` does not change.
  - The role is tested in the SQL `WHERE`, never on a row loaded earlier.
- Produces, in `conftest.py`:
  - `co_admin_course` → `SimpleNamespace(course, version, draft, main, co, main_client, co_client)`: a
    published course (`seed_publishable_version`), a second version in state `created` (`draft`), a `main`
    and a `co` row, a signed-in client each (`student_client_for`).
  - `run_world` → the fields of `co_admin_course` plus `a` and `b`: two published runs of the course,
    each `SimpleNamespace(run_id, group_id, student_id, student_client, teacher_id, teacher_client,
    mp_id, submission_id, evaluation_id, asset_id, asset_filename, sequence_id)`. Built with direct
    inserts, on the pattern of `seed_two_published_runs_same_course` and `seed_run_with_published_mp`.
    Per run: a group; a student on the roster, in the group, with an active enrolment; a teacher (another
    person); a published mini-project with one submission, one evaluation and `first_submitted_at` set
    (that field is what makes its delete need force); a run file with a `RunAssetReference` row from the
    mini-project (that row is what makes its delete need force). Three real files per run under
    `asset_tmpdir`: the submission's PDF, the evaluation's feedback file, the run file. `student_client`
    and `teacher_client` are that run's student and teacher, signed in.

- [ ] **Step 1: Write the two fixtures** and a smoke test that the superuser can read every id in
  `run_world` (`GET` on the run, the mini-project, the submission and its file, the evaluation's feedback
  file, the run file) and that the unforced deletes of the mini-project and of the run file answer 409.
  Run it. Expected: PASS. This proves the fixture before any refusal is read from it.

- [ ] **Step 2: Write the route table.**

```python
RUN_PREFIXES = ("/api/runs", "/api/mini-projects", "/api/submissions", "/api/evaluations", "/api/groups",
                "/api/teaching", "/api/courses/{course_id}/runs", "/api/courses/{course_id}/enroll",
                "/api/courses/{course_id}/students", "/api/courses/{slug}/")

def all_routes(app) -> set[tuple[str, str]]:
    # (method, path) of every route, through fastapi.routing.iter_route_contexts(app.routes)
    ...

def test_the_walker_sees_the_app():
    assert len(all_routes(app)) > 150

def test_every_run_route_is_in_the_table():
    found = {r for r in all_routes(app) if r[1].startswith(RUN_PREFIXES)}
    assert found == set(RUN_ROUTES)            # a route added later fails here until it is classified
```

  `RUN_ROUTES` maps each of today's 53 routes under those prefixes (50 run routes and a student's three
  `/api/courses/{slug}/…` mini-project routes) to a kind and a request builder `(world, run) -> (url, kwargs)`. Bodies are valid ones, copied from the existing tests of each route
  (multipart for submissions, evaluations and run files): FastAPI checks the body before the handler, so
  an invalid body answers 422 and hides the refusal.

  | Kind | Routes | Asserted |
  |---|---|---|
  | `main_only` | `DELETE /api/runs/{run_id}`, `POST …/publish`, `POST …/unpublish`, `POST` and `DELETE …/teachers` (the run's `teacher_id`), and the six course-level runs, enrol and students routes | co-admin exactly 403 with `MAIN_ADMIN_ONLY`, also when they teach the run; main admin not 401/403/404 |
  | `force` | `DELETE /api/runs/{run_id}/assets/{asset_id}?force=true`, `DELETE /api/mini-projects/{mp_id}?force=true` | co-admin 403 (the run check answers first); co-admin who teaches the run exactly 403 with `MAIN_ADMIN_ONLY`; main admin not 401/403/404 |
  | `staff` | every other route a teacher may call | co-admin 403 or 404; co-admin who teaches run A not 401/403/404 on A, and 403 or 404 on B; main admin not 401/403/404 |
  | `student` | `POST /api/mini-projects/{mp_id}/submissions` and the three `/api/courses/{slug}/…` routes | co-admin 403 or 404, also when they teach the run; the run's student not 401/403/404 |
  | `list` | `GET /api/teaching/runs` | co-admin: 200 and no run of the course; teaching co-admin: run A only; main admin: A and B |

- [ ] **Step 3: Write the tests over the table.**

```python
@pytest.mark.parametrize("route", RUN_ROUTES)
def test_co_admin_is_refused(run_world, route): ...                 # run A's request
@pytest.mark.parametrize("route", RUN_ROUTES)
@pytest.mark.parametrize("which", ["a", "b"])
def test_the_rightful_caller_is_allowed(run_world, route, which): ...
    # the main admin, or the run's student for kind `student`: proves A's and B's requests are real
@pytest.mark.parametrize("route", RUN_ROUTES)
def test_teaching_co_admin(run_world, db, route): ...               # RunTeacher(run A, co); per kind
STAFF_ROUTES = [r for r, (kind, _) in RUN_ROUTES.items() if kind == "staff"]
@pytest.mark.parametrize("route", STAFF_ROUTES)
def test_teacher_of_a_is_refused_on_b(run_world, route): ...        # run A's teacher_client on B's request

def test_teaching_co_admin_keeps_a_teachers_deletes(run_world, db):
    # on run A: a second block in the version (one mini-project per run and block) with a mini-project
    # that has no submissions, and a second run file nothing refers to
    # the teaching co-admin deletes both without force: 204, 204

@pytest.mark.parametrize("route", RUN_ROUTES)
def test_co_admin_who_is_a_student_is_a_student(run_world, db, route):
    # the co-admin joins run A as its student did: a RunStudent row in run A's group and an active
    # enrolment on the run's version (direct insert)
    # run A's student_client sends the request, then the co-admin sends the same one:
    # both are allowed (not 401/403/404), or both are refused with the same status code
    # (six routes of kind `staff` also serve the run's own students, so this is not "refused everywhere")

def test_two_roles_one_person(run_world, db, make_user):
    # the co-admin is also the main admin of a second course with one run
    # /api/teaching/runs lists that run only; GET /api/courses/{first}/runs is 403 with MAIN_ADMIN_ONLY
```

  A wrong id cannot pass as a refusal: the same builder serves every role, and
  `test_the_rightful_caller_is_allowed` fails on it, for A and for B.

- [ ] **Step 4: Run the file.** Expected: FAIL on the refusals (a co-admin is let in everywhere).
- [ ] **Step 5: Add the constant and the three functions to `authz.py`** and change the three run
  functions to count the main row only.
- [ ] **Step 6: Switch the call sites** in the Files list from `require_course_admin` to
  `require_main_admin`; in `teaching.py:45` use `main_admin_course_ids(user.id)`; in `run_assets.py:265`
  use `is_main_admin`.
- [ ] **Step 7: Run** the new file, then the whole backend suite. Expected: PASS, with no change to an
  existing test (`tests/test_enrollment.py:240` keeps its sentence because of the two-sentence rule).
- [ ] **Step 8: Commit.** `feat(roles): run and student data need the main admin or the run's teacher`

---

### Task 3: Main-admin-only version actions and the course's name

**Files:**
- Modify: `backend/mathion/api/versions.py:394,409,433,446,469` (archive, revert, delete, disable, enable)
- Modify: `backend/mathion/api/courses.py:131` (`PATCH /api/courses/{id}`)
- Test: `backend/tests/test_co_admin_main_only.py`

**Interfaces:**
- Consumes: `require_main_admin`, `MAIN_ADMIN_ONLY`, `co_admin_course` (Task 2).

- [ ] **Step 1: Write the failing tests.**

```python
MAIN_ONLY = [  # (name, method, path, body); a valid body, or 422 answers before the check
    ("archive", "POST", "/api/versions/{vid}/archive", None), ("revert", "POST", "/api/versions/{vid}/revert", None),
    ("disable", "POST", "/api/versions/{vid}/disable", None), ("enable", "POST", "/api/versions/{vid}/enable", None),
    ("delete_version", "DELETE", "/api/versions/{draft_vid}", None),
    ("patch_course", "PATCH", "/api/courses/{cid}", {"name": "New name"}),
]

@pytest.mark.parametrize("name,method,path,body", MAIN_ONLY)
def test_co_admin_is_refused_and_main_admin_is_not(co_admin_course, name, method, path, body):
    r = call(co_admin_course.co_client, ...);   assert (r.status_code, r.json()["detail"]) == (403, MAIN_ADMIN_ONLY)
    r = call(co_admin_course.main_client, ...); assert r.status_code not in (401, 403, 404)

def test_co_admin_can_author(co_admin_course, db):
    # each call is one that succeeds for the main admin too; none answers 403:
    # create a version, duplicate one, change a draft's settings, add a block, a sequence and an item,
    # upload a file, publish the draft, read the admin tree, download the archive, open the live preview,
    # start an Open edX import and upload a course archive (the bodies those routes' own tests use),
    # discard an unfinished import's draft (a created version with an unfinished-import label, inserted directly)
```

  The pieces left as they are (authoring and reading the course) are what `test_co_admin_can_author`
  guards: `courses.py:21,54,87,108`, `versions.py:204`, `blocks.py:112`, `content.py:35`, `assets.py:161`,
  `preview.py:26`, `student.py:37,152`, `olx_import.py`, `version_archive.py`.

- [ ] **Step 2: Run.** Expected: the six refusals FAIL; `test_co_admin_can_author` passes already.
- [ ] **Step 3: Switch the six call sites** to `require_main_admin`.
- [ ] **Step 4: Run** the new file, then the whole backend suite. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(roles): archive, revert, disable, enable, delete and rename need the main admin`

---

### Task 4: Managing co-admins

**Files:**
- Create: `backend/mathion/api/course_admins.py`, `backend/mathion/course_admin_email.py`
- Modify: `backend/mathion/main.py:178` (include the router after `courses_router`)
- Modify: `backend/mathion/schemas.py` (three models, after `RunTeacherResponse`, `:512`; `CoAdminCreate`
  needs `RunTeacherCreate` above it)
- Modify: `backend/mathion/api/superuser_courses.py:40-49,94-118` (use the shared email helpers)
- Modify: `backend/mathion/notifications/templates.py:14,94-111`
- Modify: `backend/mathion/notifications/dispatcher.py:76-118`
- Modify: `backend/tests/test_notifications_templates.py:98-103` (the set of kinds gains one; rename the
  test to `test_templates_dict_has_6_keys`)
- Test: `backend/tests/test_course_admins_api.py`, `backend/tests/test_notifications_co_admin.py`

**Interfaces:**
- Consumes: `require_main_admin`, `MAIN_ADMIN_ONLY`, `co_admin_course` (Task 2); `ROLE_MAIN`, `ROLE_CO`.
- Produces, in `mathion.schemas`:

```python
class CourseAdminPerson(BaseModel):
    id: int
    email: str
    full_name: str | None
    is_disabled: bool
    has_signed_in: bool          # users.last_seen_at is set

class CourseAdminsResponse(BaseModel):
    main: CourseAdminPerson | None
    co_admins: list[CourseAdminPerson]   # by lower(full_name or email), then id
    max_co_admins: int                   # 20

class CoAdminCreate(RunTeacherCreate):   # the same field and validator: stripped, lower-cased, at most 254
    pass
```

- Produces, in `mathion.api.course_admins` (`MAX_CO_ADMINS = 20`):
  - `GET /api/courses/{course_id}/admins` → `CourseAdminsResponse`; guard `require_course_admin`.
  - `POST /api/courses/{course_id}/co-admins` (`CoAdminCreate`) → 201 `CourseAdminsResponse`.
  - `DELETE /api/courses/{course_id}/co-admins/{user_id}` → 204.
  - `_locked_course(db, course_id) -> Course`: the course row `FOR UPDATE`, 404 when it is gone.
  - Both writes, in this order: `_locked_course`, `require_main_admin`, then the work.
  - POST refusals: 422 `BAD_EMAIL` (as `add_teacher`); 409 `This person is the course's main admin`;
    409 `This person is already a co-admin`; 409 `A course can have at most 20 co-admins`;
    409 `This account was deleted`. The row is written with `role=ROLE_CO`.
  - "This account was deleted" is an `IntegrityError` anywhere from adding the row to the commit: reading
    the email switch opens a savepoint that flushes the row first (see `superuser_courses.py:111-113`).
    One `try` covers the add, the email step and the commit, as `_assigned` does.
  - DELETE removes the person's row only when its role is `co`; no such row is still 204.
  - The module imports `get_or_create_user`, `email_shape_ok` and `BAD_EMAIL` by name, as `run_teachers.py`
    does, so a test can replace `course_admins.get_or_create_user`.
- Produces, in `mathion.course_admin_email` (bodies moved from `superuser_courses.py`, which now imports them):
  - `outcome(db, target: User, changed: bool) -> str` (`unchanged` / `disabled` / `email_off` / `queued`)
  - `pending(db, user_id: int, course_id: int, kind: str) -> bool`
  - `queue(db, target: User, course_id: int, kind: str, changed: bool) -> str`: adds the log row when the
    outcome is `queued` and none is pending; returns the outcome.
- Produces, in `notifications.templates`: `COURSE_CO_ADMIN_ADDED = "course_co_admin_added"` and its template:

```python
def _course_co_admin_added(ctx):
    subject = f"You are now a co-admin of {ctx.course.name}"
    body = (
        f"{_greeting(ctx.user)}\n\n"
        f'You are now a co-admin of "{ctx.course.name}" on {ctx.site_name}. '
        "You can work on it in the course editor.\n\n"
        f"Open it: {course_sign_in_url(ctx.course_slug, ctx.base_url)}\n\n"
        f"— {ctx.site_name}\n")
    return subject, body
```

- Dispatcher: `skip_reason` and `_build_render_context` treat both kinds alike. `_skip_check` asks, in
  its SQL, for the role the kind names: `course_admin_assigned` needs the person's row to be `main` (else
  `no longer admin`); `course_co_admin_added` needs it to be `co` (else `no longer co-admin`).

- [ ] **Step 1: Write `test_course_admins_api.py`.** `_ghost` is the helper of
  `tests/test_superuser_courses.py:516-521`, pointed at `mathion.api.course_admins`.

```python
def test_list_for_main_co_and_superuser(co_admin_course, admin_client): ...   # 200, same body for all three
def test_list_refused_for_others(co_admin_course, auth_client): ...           # 403
def test_list_shape(co_admin_course):
    body = co_admin_course.co_client.get(url).json()
    assert body["main"]["email"] == co_admin_course.main.email
    assert [(p["email"], p["has_signed_in"]) for p in body["co_admins"]] == [(co_admin_course.co.email, True)]
    assert body["max_co_admins"] == 20
def test_list_without_main_admin(co_admin_course, db): ...                    # main row deleted: "main" is None

def test_main_admin_adds_an_unknown_address(co_admin_course, db):
    r = co_admin_course.main_client.post(url, json={"email": "new@uni.dk"})
    assert r.status_code == 201
    assert db.query(CourseAdmin).join(User).filter(User.email == "new@uni.dk").one().role == ROLE_CO
    assert [p for p in r.json()["co_admins"] if p["email"] == "new@uni.dk"][0]["has_signed_in"] is False
def test_superuser_adds(co_admin_course, admin_client): ...                   # 201
def test_co_admin_cannot_add(co_admin_course): ...                            # 403, MAIN_ADMIN_ONLY
def test_main_admin_address_is_refused(co_admin_course): ...                  # 409, exact sentence
def test_same_address_twice_is_refused(co_admin_course): ...                  # 409, exact sentence
def test_address_is_normalised(co_admin_course): ...          # the co-admin's address in capitals, with spaces: 409
def test_twenty_first_is_refused(co_admin_course, db, make_user): ...         # 19 more rows, then 409
def test_bad_address_is_refused(co_admin_course): ...                         # 422
def test_disabled_account_is_added_without_email(co_admin_course, db, make_user): ...  # 201, no log row
def test_add_remove_add_queues_one_email(co_admin_course, db): ...            # email set up (`set_site`)
@pytest.mark.parametrize("email_mode", ["memory", "disabled"])
def test_account_deleted_meanwhile(co_admin_course, db, monkeypatch, email_mode): ...
    # _ghost: (409, "This account was deleted"), no co row, no log row

def test_remove(co_admin_course, db): ...                                     # 204, row gone
def test_remove_twice_is_done(co_admin_course): ...                           # 204, 204
def test_remove_never_touches_the_main_row(co_admin_course, db): ...          # 204, main row still there
def test_co_admin_cannot_remove(co_admin_course): ...                         # 403
def test_removed_co_admin_loses_authoring(co_admin_course): ...               # admin-tree: 403

@pytest.mark.parametrize("verb", ["add", "remove"])
def test_lock_comes_before_the_check(co_admin_course, monkeypatch, verb):
    # wrap course_admins._locked_course and course_admins.require_main_admin to record their order
    assert calls == ["lock", "check"]
def test_replaced_main_admin_is_refused(co_admin_course, db, make_user): ...  # main row moved to another user: 403
```

- [ ] **Step 2: Write `test_notifications_co_admin.py`.**

```python
def test_template_text():
    subject, body = render(COURSE_CO_ADMIN_ADDED, ctx)       # course "Stats", site "Mathion", no name
    assert subject == "You are now a co-admin of Stats"
    assert body.startswith('Hi,\n\nYou are now a co-admin of "Stats" on Mathion. ')
def test_sent_while_still_co_admin(db, ...): ...             # skip_reason(...) is None
def test_skipped_after_removal(db, ...): ...                 # "no longer co-admin"
def test_skipped_after_promotion(db, ...): ...               # the row became main: "no longer co-admin"
def test_skipped_for_disabled_account(db, ...): ...          # "recipient disabled"
def test_skipped_when_course_is_gone(db, ...): ...           # "course gone"
def test_admin_email_skipped_for_a_co_admin(db, ...): ...    # kind course_admin_assigned, row is co: "no longer admin"
```

- [ ] **Step 3: Run both files.** Expected: FAIL (404 on the new routes, unknown kind).
- [ ] **Step 4: Move the two email helpers** into `course_admin_email.py`, add `queue`, and make
  `superuser_courses.py` use them. Run `tests/test_superuser_courses.py`. Expected: PASS, unchanged.
- [ ] **Step 5: Add the schemas, the router and its include.**
- [ ] **Step 6: Add the kind, the template and the dispatcher's role check;** update the kinds test.
- [ ] **Step 7: Run** the two new files and `tests/test_notifications_*.py tests/test_superuser_courses.py`,
  then the whole backend suite. Expected: PASS.
- [ ] **Step 8: Commit.** `feat(roles): the main admin adds and removes co-admins`

---

### Task 5: What the browser is told

**Files:**
- Modify: `backend/mathion/schemas.py:36-43,243-253,323-330`
- Modify: `backend/mathion/api/courses.py:17-25,39,48,68,80-97,125,138`
- Modify: `backend/mathion/api/student.py:146-212`
- Modify: `backend/mathion/api/auth.py:31-46`
- Modify: `backend/mathion/api/content.py:136` (the tree's `course`)
- Test: `backend/tests/test_co_admin_flags.py`

**Interfaces:**
- Consumes: `is_main_admin`, `main_admin_course_ids` (Task 2).
- Produces: `CourseResponse.is_main_admin: bool = False`; `MyCourseResponse.is_main_admin: bool = False`;
  `UserResponse.has_main_admin: bool = False`; `"is_main_admin"` in the admin tree's `course` object.
- Rule everywhere: `is_admin` means may author (superuser, main admin, co-admin); `is_main_admin` means
  superuser or main admin; `has_main_admin` means superuser or main admin of at least one course.
  `has_course_admin` keeps its meaning (any admin row).

- [ ] **Step 1: Write the failing tests.** `me(client)` is the body of `GET /api/auth/me`.

```python
ROLES = [("main", True, True), ("co", True, False), ("superuser", True, True)]

@pytest.mark.parametrize("who,is_admin,is_main", ROLES)
def test_course_flags(co_admin_course, admin_client, who, is_admin, is_main):
    # by-slug, GET /api/courses/{id}, GET /api/courses, GET /api/my-courses (row and its "course"),
    # and the admin tree's "course": each carries is_main_admin == is_main; is_admin == is_admin where sent

def test_teacher_of_a_run_is_neither(run_world, student_client_for, db): ...   # by-slug: both False

def test_me_flags(co_admin_course, student_client_for, db, make_user):
    assert (me(co)["has_course_admin"], me(co)["has_main_admin"]) == (True, False)
    assert (me(main)["has_course_admin"], me(main)["has_main_admin"]) == (True, True)
    # co-admin here and main admin of a second course: has_main_admin True
```

- [ ] **Step 2: Run.** Expected: FAIL (the keys are missing).
- [ ] **Step 3: Add the three fields and set them** next to every place that sets `is_admin` or
  `has_course_admin`, and add the key to the tree.
- [ ] **Step 4: Run** the new file, then the whole backend suite. Expected: PASS.
- [ ] **Step 5: Commit.** `feat(roles): course and user responses say who is the main admin`

---

### Task 6: The superuser panel and the setup check, on the server

**Files:**
- Modify: `backend/mathion/api/superuser_courses.py`: `_rows`, `create_course`, `assign_admin`,
  `remove_admin`, `delete_impact` (at `ffeaebbf`: `:78-90,162,185-210,228-230`)
- Modify: `backend/mathion/api/superuser_users.py:66-75,84-91` (`_rows`)
- Modify: `backend/mathion/schemas.py:1103-1110,1214-1225`
- Modify: `backend/mathion/setup_state.py:77-88`
- Test: `backend/tests/test_superuser_co_admins.py`

**Interfaces:**
- Produces: `PanelCourse.co_admins: list[PanelAdmin]` (by lower(full_name or email), then id; `admin` is the
  main admin as today); `PanelUser.co_admin_of: list[PanelCourseRef]` (`admin_of` lists main-admin courses
  only, same order rule).
- Behaviour:
  - Creating a course writes `role=ROLE_MAIN`.
  - Assign: the target is already the main admin: unchanged. The target is a co-admin of the course: the
    old main row is deleted and flushed, then the target's row becomes `main` and is flushed; both happen
    in `assign_admin`, before `_assigned`, so a key error there is never reported as "This account was
    deleted". Otherwise: the main row changes in place as today, or is added.
  - Remove: deletes the main row only.
  - Delete impact: leaves out every admin row's user of the course, main and co.
  - Users page: the Admins filter and "has data" already read any admin row; they must keep doing so.
  - `course_facts`: `first` is the lowest-id course with a **main** admin, and that person;
    `without_admin` is the lowest-id course without a main row.

- [ ] **Step 1: Write the failing tests.** The file has its own `panel` fixture (the five lines of
  `tests/test_superuser_courses.py:21-26`; it returns `(client, base)`) and small local helpers:
  `courses(panel)`, `assign(panel, course_id, email)`, `roles(db, course_id)` (each admin row's email → role).

```python
def test_courses_list_shows_main_and_co(panel, db, make_user):
    row = courses(panel)[0]
    assert row["admin"]["email"] == "main@x" and [p["email"] for p in row["co_admins"]] == ["co@x"]
def test_new_course_admin_is_main(panel, db): ...                    # role == "main"
def test_assign_keeps_co_admins(panel, db, make_user): ...           # new main, both co rows still there
def test_promotion(panel, db, make_user):
    r = assign(panel, course_id, "co@x")
    assert r.status_code == 200 and r.json()["admin_email"] == "queued"
    assert roles(db, course_id) == {"co@x": "main", "other-co@x": "co"}      # the old main has no row
def test_assign_same_main_is_unchanged(panel, db, make_user): ...    # "unchanged", rows as before
def test_remove_keeps_co_admins(panel, db, make_user): ...           # 204, only co rows left
def test_remove_without_main_is_done(panel, db, make_user): ...      # only co rows: 204, rows untouched
def test_delete_impact_leaves_out_co_admins(panel, db, make_user): ...   # a co-admin's preview clicks: count 0
def test_users_filter_and_lists(panel, db, make_user):
    # filter "admins" returns the co-admin; their row: admin_of == [], co_admin_of == [course], has_data True
def test_co_admin_account_cannot_be_deleted(panel, db, make_user): ...   # 409, "This account has data ..."
def test_setup_facts_read_the_main_row(db, make_user):
    # course 1 has a co-admin only, course 2 has a main admin: first == (course 2, its main admin)
    # with no main row anywhere: first is None and without_admin == course 1's name
```

- [ ] **Step 2: Run.** Expected: FAIL (`MultipleResultsFound` on assign and remove, missing keys).
- [ ] **Step 3: Change the five reads** (in `_rows`, `assign_admin` twice, `remove_admin`, `delete_impact`)
  and the create; add `co_admins` to `_rows`.
- [ ] **Step 4: Split `admin_of` and add `co_admin_of`** in `superuser_users.py`; change `course_facts`.
- [ ] **Step 5: Run** the new file, then the whole backend suite. Expected: PASS.
- [ ] **Step 6: Commit.** `feat(roles): the superuser panel reads the main admin and lists co-admins`

---

### Task 7: Types, the course card and the header

**Files:**
- Modify: `frontend/src/lib/types.ts:12-13,18,24,217-223` and the admin tree's course type
- Modify: `frontend/src/components/course/CourseCard.svelte:32-44`
- Modify: `frontend/src/components/chrome/AppHeader.svelte:34`
- Modify: `frontend/scripts/visual-refresh-gate.sh:1710-1716,1836-1837` (the card's markup and text
  inventories) and `EXPECTED_CHECKS`
- Modify: test fixtures that build a `User`, a `Course`, a `CourseListItem` or an admin tree `course`
  (37 test files mention the flags), by the fixture rule in Global Constraints
- Test: `frontend/src/tests/CourseCard.roles.svelte.test.ts`, `frontend/src/tests/AppHeader.svelte.test.ts`;
  the card's Runs link is also read by `CourseList.svelte.test.ts` and `routeClickSites.svelte.test.ts:60-68`

**Interfaces:**
- Consumes: the flags of Task 5.
- Produces: `User.has_main_admin: boolean`; `Course.is_main_admin: boolean`;
  `CourseListItem.is_main_admin: boolean` and `CourseListItem.course.is_main_admin: boolean`;
  `is_main_admin: boolean` on the admin tree's `course`.

- [ ] **Step 1: Write the failing tests.**

```ts
it('a main admin card has Edit, Runs and ADMIN', ...)
it('a co-admin card has Edit, no Runs link, and CO-ADMIN', () => {
  expect(q('a[aria-label="Edit Stats"]')).not.toBeNull();
  expect(q('a[aria-label="Runs for Stats"]')).toBeNull();
  expect(text('.badge-admin')).toBe('CO-ADMIN');
});
it('a co-admin on a draft version still shows DRAFT', ...)
// AppHeader
it('shows Teaching to a main admin', ...)                      // has_main_admin
it('hides Teaching from a co-admin who teaches nothing', ...)  // has_course_admin only: Authoring, no Teaching
it('shows Teaching to a co-admin who teaches a run', ...)      // has_run_teacher
```

- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Add the type fields and fix the fixtures.**
- [ ] **Step 4: Change the card and the header.** The Runs link sits in `{#if course.is_main_admin}`. The
  badge is two literal spans with the same class, `ADMIN` for the main admin and `CO-ADMIN` otherwise, so
  the gate pins both texts. The header shows Teaching for `has_run_teacher || has_main_admin`.
  `defaultLandingPath` does not change.
- [ ] **Step 5: Update the two gate inventories, run** the whole frontend suite, `npm run check`, the gate.
  Expected: green, ALL PASS.
- [ ] **Step 6: Commit.** `feat(roles): the course card and the header know co-admins`

---

### Task 8: The Course admins dialog and the greyed buttons

**Files:**
- Create: `frontend/src/lib/courseAdmins.ts`, `frontend/src/components/editor/CourseAdminsModal.svelte`
- Modify: `frontend/src/lib/editorReasons.ts`
- Modify: `frontend/src/pages/editor/VersionsPage.svelte:421-425,463-471`
- Modify: `frontend/src/pages/editor/VersionEditPage.svelte:517-518,572,712-729`
- Modify: `frontend/scripts/visual-refresh-gate.sh`: pins for the dialog's rules and markup and for the
  heading button; the source pin of the editor's Delete button (`:4095`); `EXPECTED_CHECKS`
- Test: `frontend/src/tests/CourseAdminsModal.svelte.test.ts`, `frontend/src/tests/editorReasons.test.ts`,
  `frontend/src/tests/VersionsPage.slots.svelte.test.ts`, `frontend/src/tests/VersionEditPage.svelte.test.ts`

**Interfaces:**
- Consumes: the routes of Task 4; `Course.is_main_admin` and the tree's `course.is_main_admin` (Task 7).
- Produces, in `lib/courseAdmins.ts`:

```ts
export type CourseAdminPerson = { id: number; email: string; full_name: string | null; is_disabled: boolean; has_signed_in: boolean };
export type CourseAdmins = { main: CourseAdminPerson | null; co_admins: CourseAdminPerson[]; max_co_admins: number };
export const listCourseAdmins = (courseId: number) => api.get<CourseAdmins>(`/api/courses/${courseId}/admins`);
export const addCoAdmin = (courseId: number, email: string) => api.post<CourseAdmins>(`/api/courses/${courseId}/co-admins`, { email });
export const removeCoAdmin = (courseId: number, userId: number) => api.delete(`/api/courses/${courseId}/co-admins/${userId}`);
/** "Anna Berg · anna@uni.dk", or the address alone; " · not signed in yet" when they never signed in. */
export function personLine(p: CourseAdminPerson): string
```

- Produces, in `lib/editorReasons.ts`: `MAIN_ADMIN_ONLY = 'Only the main admin can do this'` and
  `mainOnlyReason(isMainAdmin: boolean): string | null`.
- `CourseAdminsModal` props: `{ course: Course; onClose: (accessLost: boolean) => void }`. It uses
  `ui/Modal.svelte` and, for Remove, the in-place question (`lib/askInPlace.svelte.ts`, `ui/AskSlot.svelte`).

**Behaviour (spec R5, and call 5 above):**
- The versions page heading gets a **Course admins** button, for everyone who may author. It opens the
  dialog; closing returns focus to the button. When the dialog closes with `accessLost`, the page loads
  its course again, and shows its own error page if the person has no access any more.
- The dialog loads the list when it opens, with a skeleton while loading. A failed load shows the error
  with **Try again**, inside the dialog; a load refused with 403 or 404 is the "access lost" case below.
- It shows `Main admin` with the person's line, or `No main admin`; then `Co-admins`, one line each; a
  disabled account gets the `disabled` chip (a copy of the `.chip-disabled` rule, with its pin).
- When not the main admin: that list only, no Remove, no add row.
- When `course.is_main_admin`: a **Remove** button per co-admin, and a row with an email field and **Add
  co-admin**.
  - Remove asks on the person's line: `Remove <name> as a co-admin?` with Remove and Cancel. The question
    is the dialog's own question, `const { own: removeAsk } = useModalAsk(labelId)`, keyed by the person's
    id and drawn on that person's line, so it goes when the dialog goes. The other lines and the add row
    are frozen with the `inert` attribute while it asks (as `ItemEditorModal.svelte:463-468` freezes its
    body), the question's own line stays live, and the Modal gets no `bodyInert`. Esc and × then reach
    the question's Cancel first.
  - After a removal goes through, the list loads again and focus goes to the next line's Remove, else the
    previous line's, else the email field (`settleTo` in `lib/askInPlace.svelte.ts:260`; it skips a target
    that is `aria-disabled` or inert, so the reload is awaited and the request flag cleared before it).
  - Add: after it goes through, the field is emptied and keeps focus, and the list shows the new line.
  - While a request runs, nothing that may hold focus becomes `disabled`: the field is `readonly`, Add
    co-admin has `loading`, the question uses its own busy state, the other Remove buttons are
    `aria-disabled` (Button's blocked look), and each handler returns at once.
  - At `max_co_admins` the field is `readonly` and Add co-admin is `aria-disabled`, with the line `A
    course can have at most 20 co-admins` under the field.
  - A refusal with 409 or 422 shows the server's sentence under the field and keeps the address and the
    focus.
  - Access lost (403 or 404 on the load, an add or a remove: the person was replaced as main admin, or
    removed, or the course is gone): the dialog's content becomes the server's sentence alone, with a
    **Close** button that takes focus. Closing reports `accessLost = true`; every other close reports false.
- On the versions page, Disable, Enable and Delete of every row are disabled for a co-admin, with the
  title `MAIN_ADMIN_ONLY` in place of their usual title. In the editor's bar, Archive, Revert, Disable,
  Enable and Delete are shown as today's rules say, but disabled with that title; Publish is untouched.
  For a co-admin, `transition` returns at once for a main-only action (archive, revert, disable, enable)
  and `deleteVersion` returns at once; `transition('publish')` works as today.
- Units and look: px, as `VersionSettingsModal.svelte`.
- jsdom enforces neither `inert` nor the loss of focus on a disabled control, so the tests read the
  attributes and the browser pass (Task 12, check 1) proves the behaviour.

- [ ] **Step 1: Write the failing tests.**

```ts
// CourseAdminsModal
it('lists the main admin and the co-admins', ...)              // "Anna Berg · anna@uni.dk"
it('says "not signed in yet" for an account that never signed in', ...)
it('shows the disabled chip for a disabled account', ...)
it('says "No main admin" when there is none', ...)
it('a co-admin sees no Remove and no add row', ...)
it('Remove asks on the line, then removes, reloads the list and moves focus to the next Remove', ...)
it('while the question asks, the other lines and the add row are inert and its own line is not', ...)
it('Esc with the question open cancels the question and keeps the dialog', ...)
it('Add co-admin posts the address, empties the field, keeps focus and shows the new list', ...)
it('a 409 shows the server sentence under the field and keeps the address', ...)   // "This person is already a co-admin"
it('while a request runs the field is readonly, Add co-admin is loading and no button is disabled', ...)
it('at twenty co-admins the field is readonly and the line says why', ...)
it('a failed load shows Try again', ...)
it('a 403 on add leaves the server sentence alone with Close; closing reports access lost', ...)
it('a 403 on remove closes the question and does the same', ...)
it('a 403 on the load does the same', ...)
it('an ordinary close reports false', ...)
// editorReasons
expect(mainOnlyReason(false)).toBe('Only the main admin can do this'); expect(mainOnlyReason(true)).toBeNull();
// VersionsPage
it('shows the Course admins button to a co-admin, and closing the dialog returns focus to it', ...)
it('loads the course again when the dialog reports access lost', ...)
it("greys a row's Disable, Enable and Delete for a co-admin, with the tip", () => {
  expect(btn('#v-1-delete').disabled).toBe(true);
  expect(btn('#v-1-delete').title).toBe('Only the main admin can do this');
});
it('leaves them live for the main admin', ...)
// VersionEditPage
it('greys Archive, Revert, Disable, Enable and Delete for a co-admin, each in the state that shows it', ...)
it('Publish works for a co-admin', ...)                        // the click reaches the publish request
```

- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Write `courseAdmins.ts` and the two exports in `editorReasons.ts`.**
- [ ] **Step 4: Write the dialog.** Layout as the spec's sketch.
- [ ] **Step 5: Add the button and the greyed states** to the two pages.
- [ ] **Step 6: Update the gate, run** the whole frontend suite, `npm run check`, the gate. Expected:
  green, ALL PASS.
- [ ] **Step 7: Commit.** `feat(roles): the Course admins dialog; main-admin buttons are greyed for co-admins`

---

### Task 9: The run pages

**Files:**
- Modify: `frontend/src/pages/runs/RunListPage.svelte:45,53-58,123,129,137`
- Modify: `frontend/src/pages/runs/RunDetailPage.svelte:91,146,260,450-453`
- Modify: `frontend/src/components/runs/RunTeachersTab.svelte:107,130,140`,
  `RunMiniProjectsTab.svelte:164-166,252-256,287,295,303,363`, `RunAssetsTab.svelte:708,854`,
  `RunGroupsTab.svelte:166-169`, `MiniProjectModal.svelte:690`, `RunRosterTab.svelte:80,679`,
  `RunOverviewTab.svelte:111,127`
- Modify: `frontend/src/lib/runs.ts` (one helper)
- Modify: the tests that pin the hints below, and the run fixtures (41 overrides mean "teacher" by
  `is_admin: false`; see the fixture rule), among them `RunDetailPage.publish`, `RunMiniProjectsTab`,
  `MiniProjectModal.*`, `RunListPage`, `NewRunModal`
- Test: `frontend/src/tests/runsMainAdmin.test.ts`, `frontend/src/tests/RunListPage.svelte.test.ts`,
  `frontend/src/tests/RunDetailPage.svelte.test.ts`

**Interfaces:**
- Consumes: `Course.is_main_admin` (Task 7).
- Produces, in `lib/runs.ts`: `teachesNothingHere(course: Course, rows: TeachingRunRow[]): boolean` (the
  person may author the course, is not its main admin, and none of the rows is this course's).
- Rule: under `pages/runs` and `components/runs`, every read of `course.is_admin` becomes
  `course.is_main_admin`; `RunDetailPage`'s `isAdmin` is `course?.is_main_admin === true`.

**Behaviour:**
- `RunListPage`: a main admin (or superuser) gets today's admin view. Anyone else gets the teacher rows.
  When `teachesNothingHere`, the page shows the page error `You don't have access to this course's runs.`
  and does not call `listRuns`.
- `RunDetailPage`: a 403 while loading shows that same sentence instead of the server's text.
- A co-admin who teaches a run gets the teacher's view: no button that the server would refuse.
- Hints (call 2): in the user-visible texts of these files, "a course admin" and "course admins" become
  "the main admin", with the verb in the singular. They are: `Ask the main admin to re-enable it` ·
  `…locked until the main admin re-enables it.` · `Ask the main admin to unpublish the run and enable
  groups.` (two places) · `Only the main admin can force-delete a referenced asset.` (two places) ·
  `Ask the main admin to force-delete.` · `Only the main admin can force delete.` · `The main admin must
  publish this run first` · `The main admin publishes it; then students can be added.` · `The main admin
  publishes this run.` · `…ask the main admin to unpublish.`

- [ ] **Step 1: Write the failing tests.**

```ts
// runsMainAdmin.test.ts: a pin on the source
const files = import.meta.glob(['../pages/runs/*.svelte', '../components/runs/*.svelte'], { query: '?raw', import: 'default', eager: true });
it('no run screen reads is_admin', () => {
  for (const [name, src] of Object.entries(files)) expect(src, name).not.toMatch(/\bis_admin\b/);
});
// one code comment matches as well (MiniProjectModal.svelte:178): reword it, and RunMiniProjectsTab.svelte:160 with it
it('no run screen sends people to "a course admin"', () => {
  for (const [name, src] of Object.entries(files)) expect(src, name).not.toMatch(/course admins? (can|must|to|publishes|re-enables)/i);
});
// RunListPage
it('a co-admin who teaches no run sees the no-access page and listRuns is not called', ...)
it('a co-admin who teaches one run sees it as a teacher, with no New run button', ...)
it('the main admin sees every run and the New run button', ...)
// RunDetailPage
it('a 403 shows "You don\'t have access to this course\'s runs."', ...)
it('a co-admin who teaches the run gets no publish, unpublish or delete button', ...)
```

- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Change the reads, the hints and the two pages; fix the fixtures and the pinned hints.**
- [ ] **Step 4: Run** the whole frontend suite, `npm run check`, the gate. Expected: green, ALL PASS.
- [ ] **Step 5: Commit.** `feat(roles): run pages ask for the main admin`

---

### Task 10: The panel's hover list becomes shared code

A move, with no change in what the Users page does. It exists so that Task 11 can show the same list on
the Courses page (call 3).

**Files:**
- Create: `frontend/src/lib/hoverList.svelte.ts`, `frontend/src/components/superuser/HoverListBox.svelte`
- Modify: `frontend/src/pages/superuser/SuperuserUsers.svelte:73,181-240,276,305-306,361-365,438-456`
- Modify: `frontend/scripts/visual-refresh-gate.sh:6258-6266` (the `.u-tip` checks) and `EXPECTED_CHECKS`
- Test: `frontend/src/tests/SuperuserUsers.svelte.test.ts` (unchanged, and green)

**Interfaces:**
- Produces, in `lib/hoverList.svelte.ts`: `class HoverList`, holding today's tip state and handlers. Its
  public members are arrow properties, so they can be passed as handlers:
  - `anchor: (el: HTMLElement) => () => void`: an attachment for a chip that carries its list in
    `data-tip`; it wires `mouseenter`, `mouseleave`, `focus`, `blur` and the cleanup `chipGone` does today.
  - `restore: () => void`: today's `restoreTip`, for a scroll box's `onscroll` (`:276`).
  - `follow: () => void`: after a reload, places the tip again on its chip if the chip stayed (`:73`).
  - What the box needs: the tip's state, the enter, leave, move, press and Escape handlers, and the
    hover timer's cancel (for the cleanup effect).
  The pointer-move rule looks for `[data-tip]`, not `.chip[data-tip]`, so the Courses page's chip needs
  no borrowed class.
- Produces: `HoverListBox.svelte`, props `{ list: HoverList }`: the fixed box, still with class `u-tip`
  (the tests find it by that class), its handlers, the `svelte:window` listeners, the cleanup effect of
  `:223` and the CSS, moved as they are.

- [ ] **Step 1: Run** `npm test -- src/tests/SuperuserUsers.svelte.test.ts` and the gate. Expected: green,
  ALL PASS. This is the reference.
- [ ] **Step 2: Move the code** into the class and the component. The Users page keeps one
  `const tips = new HoverList()`, `{@attach tips.anchor}` on each chip with a list, `tips.follow()` after a
  reload, `onscroll={tips.restore}` on the scroll box, and one `<HoverListBox list={tips} />`.
- [ ] **Step 3: Move the gate's `.u-tip` checks.** Today they hang on the Users page's style hash
  (`:6260-6266`). They move under an anchor of the new component (an `own` line and a `uniq1 u-tip` line,
  each a counted check), and `EXPECTED_CHECKS` rises by the checks added.
- [ ] **Step 4: Run** the whole frontend suite, `npm run check`, the gate. Expected: green with no change
  to `SuperuserUsers.svelte.test.ts`, ALL PASS.
- [ ] **Step 5: Commit.** `refactor(panel): the hover list is shared code`

---

### Task 11: The superuser panel's pages

**Files:**
- Modify: `frontend/src/lib/superuser.ts:26-34,157-168,236-293`
- Modify: `frontend/src/pages/superuser/SuperuserCourses.svelte:52-60,163,181-189`
- Modify: `frontend/scripts/visual-refresh-gate.sh` (the Courses cell's markup and the chip's rule) and
  `EXPECTED_CHECKS`
- Modify, typed fixtures that the new required fields break: `frontend/src/tests/EditAccountDialog.svelte.test.ts`
  (`co_admin_of`); `EditCourseDialog.svelte.test.ts:20,24`, `DeleteCourseDialog.svelte.test.ts:15` and
  `SuperuserSetup.svelte.test.ts:1929` (`co_admins`)
- Test: `frontend/src/tests/SuperuserCourses.svelte.test.ts`, `frontend/src/tests/SuperuserUsers.svelte.test.ts`,
  `frontend/src/tests/superuserApi.test.ts` (`roleChips`, `disableWarning`, `peopleTip`)

**Interfaces:**
- Consumes: `PanelCourse.co_admins`, `PanelUser.co_admin_of` (Task 6); `HoverList`, `HoverListBox` (Task 10).
- Produces, in `lib/superuser.ts`:
  - `PanelCourse.co_admins: PanelAdmin[]`; `PanelUser.co_admin_of: PanelCourseRef[]`.
  - `coAdminsLabel(n: number): string` (`+ 1 co-admin`, `+ 2 co-admins`).
  - `peopleTip(people: PanelAdmin[]): { items: string[]; tip: string }`: one line per person, the name or
    else the address; a name that repeats gets its address in brackets (the file's private `told`, as on
    the Users page); `tip` is the capped text (the file's private `tip`).

**Behaviour:**
- Courses page: after the main admin (or after `No admin`, which stays for a course without one), when
  `co_admins` is not empty, a chip with `coAdminsLabel(n)`. It is a tab stop with the shared hover list
  (`peopleTip`), and a visually hidden list holds every line for a screen reader. The page has one
  `const tips = new HoverList()` and one `<HoverListBox list={tips} />`; its scroll box (`:163`) gets
  `onscroll={tips.restore}` and `load` (`:52`) calls `tips.follow()` after a reload, as the Users page
  does. The panel has no control that edits co-admins.
- Users page: `roleChips` adds a chip `Co-admin (N)` after `Admin (N)`, same kind and same list rule.
- `disableWarning` (call 4): after the admin part, `is a co-admin of A and B`, or `is a co-admin of N
  courses` for more than two, joined by the function's existing comma and "and" rules.

- [ ] **Step 1: Write the failing tests.**

```ts
expect(coAdminsLabel(1)).toBe('+ 1 co-admin'); expect(coAdminsLabel(2)).toBe('+ 2 co-admins');
it('peopleTip tells two people with one name apart by their addresses', () => {
  expect(peopleTip([anna1, anna2]).items).toEqual(['Anna Berg (a1@uni.dk)', 'Anna Berg (a2@uni.dk)']);
});
it('a course with two co-admins shows "+ 2 co-admins" and lists their names on focus', ...)
it('a course with co-admins and no main admin shows "No admin" and the chip', ...)
it('a course without co-admins shows no chip', ...)
it('roleChips gives Admin (1) and Co-admin (2) for a person with both', () => {
  expect(roleChips(u).map((c) => c.text)).toEqual(['Admin (1)', 'Co-admin (2)']);
});
it('disableWarning names a co-admin\'s courses', () => {
  expect(disableWarning(coOfStats)).toContain('Lars Holm is a co-admin of Stats. ');
});
```

- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Add the type fields, `coAdminsLabel`, `peopleTip`, the chip in `roleChips`, the part in
  `disableWarning`, and the Courses page chip with its hover list; fix the typed fixtures.**
- [ ] **Step 4: Update the gate, run** the whole frontend suite, `npm run check`, the gate. Expected:
  green, ALL PASS.
- [ ] **Step 5: Commit.** `feat(roles): the superuser panel shows co-admins`

---

### Task 12: The browser pass, the docs and the backlog item

**Files:**
- Modify: `PROJECT.md` (two sentences where course administrators are introduced: one main admin set by
  the superuser; co-admins added by the main admin, who write and publish the course but do not archive,
  revert, disable, enable or delete a version and manage no runs)
- Create: `docs/backlog/website-roles-and-block-publishing.md` (the website's Authoring and Teaching pages
  change in the release that ships co-admins and publishing by block; format per the `backlog` skill)

- [ ] **Step 1: Run the whole backend suite, the whole frontend suite, `npm run check` and the gate.**
  Expected: all green, ALL PASS.
- [ ] **Step 2: Browser pass in agent-browser**, dev servers on 127.0.0.1, two signed-in people on one
  course (a main admin and a co-admin), plus a superuser panel link. One check at a time:
  1. Main admin: Course admins opens; add an address; it appears with "not signed in yet" and the field
     keeps focus; Remove asks on the line and its buttons work by mouse and by keyboard; Esc cancels the
     question first; after the removal focus is on the next Remove or the field.
  2. Co-admin: the dialog lists everyone, with no Remove and no add row.
  3. Co-admin: Disable and Delete on a version row are grey with the tip; in the editor Archive, Revert
     and Disable are grey, Publish works.
  4. Co-admin: the course card says CO-ADMIN and has no Runs link; the header has no Teaching.
  5. Co-admin: `/teaching/<slug>` shows "You don't have access to this course's runs."; a run's address
     shows "You don't have access to this run." (owner 2026-12-04).
  6. Main admin makes the co-admin a teacher of a run: the co-admin gets Teaching, sees that run only, as
     a teacher, and the hints name the main admin.
  7. Superuser panel: the Courses row shows "+ 1 co-admin" with the name in the hover list, by mouse and
     by keyboard; the Users page's hover lists work as before; changing the main admin to the co-admin
     leaves one person in one role; the Users page shows the Co-admin chip. In Edit, clearing the admin's
     email on a course with co-admins shows "<course> will have no admin. Its co-admins keep their
     access." (owner 2026-12-04); a course without co-admins shows the first sentence only.
  8. A course with one admin: every page as before, plus the Course admins button.
  Only what is specific to Safari goes to the owner (keyboard focus in the dialog, the tooltip on a
  disabled button, the hover list on the Courses page).
- [ ] **Step 3: Write the two docs.**
- [ ] **Step 4: Commit.** `docs(roles): PROJECT.md and the website backlog item`
