# Deadline Reminders and Teacher Summary Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Students are reminded once before a mini-project deadline, teachers get one summary after it, and
emails show dates in the site's time zone.

**Architecture:** A new module, `mathion/deadline_emails.py`, holds the rules as queries. Once an hour the
email sender's loop calls it, and it adds ordinary rows to `notification_log`. The sender asks the same module
again just before it sends each row. The site's time zone is one new column in `site_settings`.

**Tech Stack:** FastAPI, SQLAlchemy 2, Postgres, Alembic, pytest; Svelte 5, vitest. No new package.

**Spec:** `docs/superpowers/specs/2026-12-20-deadline-reminders-design.md`

## Global Constraints

- Times: report due from 3 days to 6 hours before; revision from 2 days to 6 hours before; summary from
  10 minutes to 1 day after. The start counts, the end does not.
- "The deadline" is the soft one, else the hard one. No text names or hints at the hard deadline.
- Dates: `14 Jan 2027 at 23:59`, with ` UTC` after it when the zone is not set, unknown or UTC itself. English
  month names from the fixed list `_MONTHS`, never `%b`.
- Every course, run and mini-project name in straight double quotes. Never an email address for a name.
- Deadlines are compared as datetimes in Python, never as text.
- Code comments: one short line. One pytest at a time, `backend/.venv` only. UI task: style gate and a browser
  pass before its commit. Each commit needs the owner's OK and ends with the Co-Authored-By line.

## Review Focus

1. The mail server is down for three days: no reminder about a deadline that has passed (Task 4).
2. A student in two runs of a course hears only about the current one (Task 3).
3. A group whose second report waits is not reminded, even when its first evaluation is edited (Task 3).
4. A site that updates with deadlines already inside the sending time: one email each, at the first look
   (Task 3).
5. A deadline on the night the clocks change, and a zone the server does not know (Task 1).

## Files

| File | What it holds |
|---|---|
| `backend/mathion/site_time.py` (new) | the known zones and the date text |
| `backend/mathion/deadline_emails.py` (new) | who, when, already prepared, the summary's numbers, the hourly look |
| `backend/mathion/notifications/templates.py`, `dispatcher.py` | the three texts, the date sentences, the check before sending |
| `backend/mathion/models_auth.py`, `site_settings.py`, `schemas.py`, `api/superuser_settings.py` | the setting |
| `frontend/src/lib/panelForms/timeZoneForm.svelte.ts`, `components/superuser/fields/TimeZoneField.svelte`, `components/superuser/EditTimeZoneDialog.svelte` (new) | the field, shared by Settings and Set up |

---

### Task 1: The time zone on the server

**Files:**
- Create: `backend/mathion/site_time.py`, `backend/alembic/versions/c7e1a4b9d3f6_site_time_zone.py`
- Modify: `models_auth.py` (SiteSettings), `site_settings.py` (view), `schemas.py` (PanelSite, SiteIn),
  `api/superuser_settings.py`, `notifications/templates.py` (`_MONTHS` moves to `site_time`), `Dockerfile`
- Test: `backend/tests/test_site_time.py` (new), `test_superuser_settings.py`, `test_site_settings.py`,
  `test_migration_site_settings.py`

**Interfaces:**
- Produces: `site_time.known_zones() -> list[str]` (sorted, cached: the names in `Africa/ America/ Antarctica/
  Arctic/ Asia/ Atlantic/ Australia/ Europe/ Indian/ Pacific/`, and `UTC`);
  `site_time.when(at: datetime, zone: str) -> str`.
- Produces: `SiteSettings.time_zone: Mapped[str]`, `String(64)`, not null, `server_default=""`; the same field
  on `SiteSettingsView`, default `""`.
- Produces: `PanelSite(base_url: str, time_zone: str, time_zones: list[str])`;
  `PATCH /api/superuser/{token}/settings/site` with `{"time_zone": str}` → `PanelSettings`.

- [ ] **Step 1: Write the failing tests**

```python
AT = datetime(2027, 1, 14, 22, 59, tzinfo=timezone.utc)

def test_when():
    assert when(AT, "Europe/Copenhagen") == "14 Jan 2027 at 23:59"
    assert when(AT, "") == "14 Jan 2027 at 22:59 UTC"
    assert when(AT, "Mars/Base") == "14 Jan 2027 at 22:59 UTC"
    assert when(AT, "UTC") == "14 Jan 2027 at 22:59 UTC"

def test_when_follows_summer_time():
    assert when(datetime(2027, 3, 28, 0, 30, tzinfo=timezone.utc), "Europe/Copenhagen") == "28 Mar 2027 at 01:30"
    assert when(datetime(2027, 3, 28, 1, 30, tzinfo=timezone.utc), "Europe/Copenhagen") == "28 Mar 2027 at 03:30"

def test_known_zones():
    zones = known_zones()
    assert zones == sorted(zones) and "Europe/Copenhagen" in zones and "UTC" in zones
    assert not [z for z in zones if z.startswith(("Etc/", "posix", "right"))]
```

  In `test_superuser_settings.py`: `test_time_zone_is_saved_and_shown` (empty at first; after the PATCH the
  answer and a new GET say `Europe/Copenhagen`; `time_zones` equals `known_zones()`);
  `test_unknown_time_zone_is_refused` (422, "Choose a time zone from the list.", for `"Mars/Base"` and `""`; the
  saved zone stays); the other PATCH tests' access checks repeated for this address.
  `test_a_time_zone_is_no_set_up_step` (the PATCH leaves `site_name_kept` and `sign_in_kept` as they were). The
  existing test at line 149 pins the Site answer exactly: update it.
  In `test_migration_site_settings.py`: after the upgrade an existing row has `time_zone == ""`.

- [ ] **Step 2: Run them and see them fail** Run: `cd backend && .venv/bin/pytest tests/test_site_time.py
  tests/test_superuser_settings.py tests/test_migration_site_settings.py -q` Expected: FAIL, no module
  `mathion.site_time`.

- [ ] **Step 3: Implement.** `when` uses `ZoneInfo`, and UTC on `ZoneInfoNotFoundError` or `ValueError`. The
  migration follows `b4d8f2a6c1e9` and only adds the column (downgrade drops it). The PATCH uses `_bad` and
  `get_row`, as `save_limits` does. After the `pip install` line the Dockerfile gets
  `RUN python -c "import zoneinfo; zoneinfo.ZoneInfo('Europe/Copenhagen')"`.

- [ ] **Step 4: Run them again.** Expected: PASS. Then the whole backend suite in the background.

- [ ] **Step 5: Reviews, the owner's OK, commit** `feat(settings): a time zone for the site's emails`.

---

### Task 2: The time zone in Settings and Set up

**Files:**
- Create: the three frontend files in the table above
- Modify: `frontend/src/lib/superuser.ts`, `pages/superuser/SuperuserSettings.svelte`,
  `components/superuser/setup/StepSite.svelte`
- Test: `frontend/src/tests/timeZoneForm.test.ts` (new), `SuperuserSettings.svelte.test.ts`,
  `SuperuserSetup.svelte.test.ts`, `SuperuserShell.svelte.test.ts` (stub data)

**Interfaces:**
- Consumes: Task 1's `PanelSite` and PATCH.
- Produces: `saveSite(token: string, body: { time_zone: string }): Promise<PanelSettings>`;
  `class TimeZoneForm extends PanelForm<string>` with `constructor(saved: string, zones: string[],
  browserZone?: string)`, `value`, `changed` (the person picked another one), `savable` (`value !== '' &&
  value !== saved`), `body()`.

- [ ] **Step 1: Write the failing form tests**

```ts
const Z = ['Asia/Kolkata', 'Europe/Copenhagen', 'UTC'];
test('nothing saved: the browser zone is chosen and can be saved, but is no change', () => {
  const f = new TimeZoneForm('', Z, 'Europe/Copenhagen');
  expect([f.value, f.changed, f.savable]).toEqual(['Europe/Copenhagen', false, true]);
});
test('a browser zone the server does not know: nothing is chosen', () => {
  const f = new TimeZoneForm('', Z, 'Asia/Calcutta');
  expect([f.value, f.changed, f.savable]).toEqual(['', false, false]);
});
test('a saved zone is shown and is not savable until changed', () => {
  const f = new TimeZoneForm('UTC', Z, 'Europe/Copenhagen');
  expect([f.value, f.savable]).toEqual(['UTC', false]);
  f.value = 'Asia/Kolkata';
  expect([f.changed, f.savable]).toEqual([true, true]);
});
test('a saved zone the server no longer knows: nothing is chosen', () => {
  expect(new TimeZoneForm('Mars/Base', Z, 'UTC').value).toBe('');
});
```

- [ ] **Step 2: Write the failing page tests.** Settings: the Site card's line **Time zone** says
  `Europe/Copenhagen`, or "Not set: emails show times in UTC", or "Mars/Base is not known on this server: emails
  show times in UTC"; the pencil "Edit time zone" opens a dialog of the same name; with nothing saved, Save works
  at once for the browser's zone and is blocked while nothing is chosen; Save sends `{time_zone}` and the card
  shows the answer; a 422 sentence shows in the dialog; the note "Set on the server, because every link Mathion
  sends is built from it." sits under the address. Set up: with nothing saved and an untouched form the button is
  **Save and continue** and it sends the zone, then "step 2 saved", also on a step that is already done; Back and
  Skip ask nothing and send nothing; a zone the person changed does ask; the order of saves is name, logo, zone;
  when the name saves and the untouched zone fails, the next press sends the zone again, then "step 2 saved".
  Existing tests to update: Settings 178 (no pencil on Site), Set up 519 (one more settings read).

- [ ] **Step 3: Run and see them fail.** Run: `cd frontend && npm test -- timeZoneForm SuperuserSettings
SuperuserSetup`

- [ ] **Step 4: Implement.** The field is a native `<select>` labelled "Time zone", with the hint "For the dates
  in emails." and a disabled first option "Choose a time zone" while nothing is chosen. `browserZone` defaults to
  `Intl.DateTimeFormat().resolvedOptions().timeZone`. `StepSite` loads `getBranding` and `getSettings` together;
  the zone joins every place that handles the name and the logo: `dirty`, `reason` and `discard` use
  `zone.changed`; `mode`, `ready`, `canSave` and the `due && !changed` retry check use `zone.savable`; `held`,
  `clearErrors` and the shown error include `zone.error`. The existing Set up tests get a saved zone in their
  stub.

- [ ] **Step 5: Run them again, then** `npm test`, `npm run check`, `npm run build` and the style gate.
  Expected: all green. Then a browser pass: both dialogs in Chrome and WebKit, by mouse and by keyboard.

- [ ] **Step 6: Reviews, the owner's OK, commit** `feat(panel): choose the site's time zone in Settings and Set up`.

---

### Task 3: Who is due an email

Not yet called from the sender; Task 4 does that.

**Files:**
- Create: `backend/mathion/deadline_emails.py` (`templates` and `dispatcher` import it, so it imports nothing from
  `mathion.notifications` at the top; `queue_if_due` imports `DEV_MODES` inside the function)
- Test: `backend/tests/test_deadline_emails.py` (new)

**Interfaces:**
- Produces:

```python
MINI_PROJECT_DUE = "mini_project_due"
MINI_PROJECT_REVISION_DUE = "mini_project_revision_due"
MINI_PROJECT_SUMMARY = "mini_project_summary"

class Due(NamedTuple):
    user_id: int
    run_id: int
    mini_project_id: int
    deadline: datetime

def due(db, kind: str, now: datetime, *, user_id: int | None = None,
        mini_project_id: int | None = None) -> list[Due]   # every rule but "already prepared"
def still_due(db, row: NotificationLogEntry, now: datetime) -> bool      # the same rules and the same deadline
def deadline_to_name(db, row: NotificationLogEntry, now: datetime) -> datetime | None   # for the two old emails
def told_another_date(db, row: NotificationLogEntry) -> bool             # "The deadline has moved"
def last_rejected(db, row: NotificationLogEntry) -> bool                 # "needs to hand in a new report"
class Summary(NamedTuple):
    missing: list[str]
    rejected: list[str]
    handed_in: int
    waiting: int
    ungrouped: int
def summary(db, mini_project_id: int, deadline: datetime) -> Summary
def queue(db, kind: str, now: datetime) -> int                           # one kind, one transaction
def queue_if_due(state, now: datetime) -> None                           # once an hour; sets state.deadline_look_due_at
```

- A row's payload: `{"run_id", "mini_project_id", "deadline": deadline.isoformat()}`. The two old emails get the
  same `deadline` key when they are sent (Task 4).
- "Already prepared": a row of the same person, kind, mini-project and deadline whose `error` does not start with
  `skipped:`. One query loads the rows of all the people found; the comparison is in Python.
- "Already told": a row of the matching old kind for the same person and mini-project that is waiting (no
  `sent_at`, no `error`), or was sent at or after the start of the sending time with this `deadline`.
  `mini_project_published` matches the first report, `evaluation_received` the revision.

- [ ] **Step 1: Write the failing tests.** One fixture: a published run with Groups A and B, a teacher, and a
  published mini-project with soft `D`, hard `D + 5 days`, resubmission `D + 10 days`. Rows are written straight
  to the database and `now` is passed in.
  - Times, for each kind: due at the start and one second before the end; not one second before the start, nor at
    the end.
  - Deadline: soft wins over hard; without a soft one the hard one counts; a revision uses the resubmission date.
  - Report due: nothing handed in → due; rejected → due; waiting, accepted, revision asked → not due.
  - Revision due: minor and major → due; first report rejected, second waiting, then the **first** evaluation
    edited to a revision → not due.
  - A deadline equal to a time with another UTC offset is the same deadline.
  - Not due, one test each: mini-project, block or run unpublished; version disabled; the student's current run is
    another one; enrolment ended; no group; group disabled; account disabled.
  - Already told: the old email sent inside the time with this date → not due; sent before it, or with another
    date → due; still waiting → not due; the wrong kind of old email with the same date → due.
  - `still_due`: every "Not due" and "Already told" case above again, for a row that was queued before the change;
    unchanged → true; the deadline moved → false; its own waiting row does not count against it.
  - `told_another_date`: another date sent in a reminder of the same kind → true, earlier or later; in "New
    mini-project" → true for the first report, false for the revision; in "New evaluation" the other way round;
    only waiting or skipped, the same date, or another mini-project → false.
  - `deadline_to_name`: the first and the revision date, also long before the reminder's time, and for a student
    without a group (first date only); none when the date has passed, the run is not the student's current one, the
    group has handed in, the result was changed to accepted, or a newer report exists.
  - `last_rejected`: last report rejected → true; rejected, then a new report → false; none → false.
  - `queue`: a second call adds nothing; a moved deadline adds one; moved back adds none if the first was sent and
    one if it was skipped; a row failed for good is not repeated; a first look with two mini-projects and all three
    kinds inside their times adds one row per person, kind and mini-project.
  - A deadline moved to tomorrow, and a student put in a group seven hours before it → due.
  - `queue_if_due`: nothing while email is off and the hour is not used up; works in the `file` mode with email
    off; runs once an hour; one kind that raises is logged and the other two still run.
  - Summary teachers: two active teachers → one row each, also in a run with no students; a disabled
    teacher, a removed one and a course admin who is not a teacher → not; nothing at the revision date; published a
    day after the soft deadline → nothing.
  - `summary`, one group per case: no report → missing; report on time, or exactly at the deadline → handed in and
    waiting; only a late report → missing and waiting; rejected → rejected; accepted → handed in, not waiting;
    rejected then a late new report → missing and waiting; on time, revision asked, revised after the deadline →
    handed in; disabled group → nowhere; with no report, an empty group and a group whose students are all
    disabled or have moved to another run → nowhere; the empty group with a report on time → handed in. Students
    without a group: only those who could hand in. Names ordered by `Group.name`, `Group.id`.

- [ ] **Step 2: Run and see them fail.** Run: `cd backend && .venv/bin/pytest tests/test_deadline_emails.py -q`

- [ ] **Step 3: Implement.** One base `SELECT` has `MiniProject`, `Run`, `CourseVersion` and `Block`
  (`student_runs.open_block`) with the published and not-disabled rules. The summary joins `RunTeacher` and `User`
  to it. The reminders join `RunStudent`, `User`, the active `StudentEnrollment` of the same user **and** run, and
  the group. The last report is a correlated subquery on the highest `submission_number`. `deadline_to_name`: for
  `mini_project_published` the first deadline if it is ahead, the student rules hold (no group needed) and the
  group, if any, has no report or a rejected one; for `evaluation_received` the resubmission date if it is ahead,
  the rules for a revision hold and the evaluation in the payload is the last report's; else `None`.

- [ ] **Step 4: Run them again.** Expected: PASS.

- [ ] **Step 5: Reviews, the owner's OK, commit** `feat(emails): the rules for deadline reminders and the teacher
summary`.

---

### Task 4: Send them

**Files:**
- Modify: `backend/mathion/notifications/templates.py`, `backend/mathion/notifications/dispatcher.py`
- Test: `test_notifications_templates.py`, `test_notifications_dispatcher.py`, `test_dispatcher_settings.py`,
  `test_notifications_lifespan.py`; `test_notifications_co_admin.py` and `test_notifications_actor.py` call the two
  functions whose arguments change, some fakes in the dispatcher tests copy them, the template tests count six
  kinds, and `test_auth_cleanup.py` 149-172 runs the loop without settings: update those

**Interfaces:**
- Consumes: everything Task 3 produces, `site_time.when`, `SiteSettingsView.time_zone`.
- Produces: `RenderContext` gains `due: Optional[datetime] = None`, `moved: bool = False`,
  `rejected: bool = False`, `time_zone: str = ""`, `summary: Optional[Summary] = None`.
  `skip_reason(db, row, now)`; `_build_render_context(db, row, site_name, time_zone, now)`;
  `_run(..., time_zone: str = "")`.

- [ ] **Step 1: Write the failing template tests** with the spec's five texts word for word: both reminders, the
  rejected start, "The deadline has moved: it is now due on 14 Jan 2027 at 23:59.", the whole summary, the summary
  with only "Handed in: 0 groups", `1 group` / `3 groups` and `1 report` / `2 reports`, and the added sentence in
  the two old emails (with a date, without one). Reminders link to
  `/courses/{course}/blocks/{block}/mini-project`, the summary to `/teaching/{course}/runs/{id}?tab=submissions`.
  `test_no_text_names_the_hard_deadline`: every template with both dates set; the hard date and the word "hard"
  are in none.

- [ ] **Step 2: Write the failing sender tests** (real database, `MemoryMailer`):
  - a queued reminder is sent with the right date in the site's zone; a run with no zone saved says UTC;
  - handed in, deadline moved, taken out of the group, and time ended since it was queued → `error` is
    `skipped: no longer due`, nothing sent;
  - the mail server down for three days, then up: the old reminder is skipped, not sent;
  - after a rejected report the email asks for a new report; after a moved deadline it says it has moved;
  - a waiting row does not stop itself ("already prepared" is not checked here);
  - "New mini-project" and "New evaluation" name the date and, once sent, their payload holds it; a soft deadline
    added after the row was queued is the one named; an accepted result and a past date name none;
  - the summary's numbers are the ones at sending, not at queueing; a failed send leaves the payload as it was;
  - an old row without `deadline` in its payload still sends;
  - the loop calls `queue_if_due` next to the cleanup, not after shutdown, and an error there does not stop it.

- [ ] **Step 3: Run and see them fail.** Run: `cd backend && .venv/bin/pytest
tests/test_notifications_templates.py tests/test_notifications_dispatcher.py -q`

- [ ] **Step 4: Implement.** The skip reason is the text `no longer due`. For the two old kinds the payload is
  replaced with a new dict in the same commit that sets `sent_at`. `_tick_once` passes the saved zone in every
  email mode.

- [ ] **Step 5: Run them again, then the whole backend suite** in the background. Expected: PASS.

- [ ] **Step 6: Check in the real app.** Scratch course on the dev servers with email written to files: three
  mini-projects, their first emails sent, then: one deadline moved from 36 to 48 hours ahead, one revision date
  moved from 24 to 30 hours ahead, one soft deadline 15 minutes ago with the hard one ahead. Restart, so a look
  runs at once. Read the three files: both reminders say the deadline has moved. Then one real student page: the
  date in the email equals the page's date in the same zone.

- [ ] **Step 7: Reviews, the owner's OK, commit** `feat(emails): deadline reminders and the teacher summary`.

---

### Task 5: The texts around it

**Files:**
- Modify: `docs/superpowers/specs/2026-04-19-mathion-platform-design.md` (§7), `site/learning.html`,
  `site/teaching.html`, `site/running.html`, `site/shots.json` if a step changes, `site/img/run-settings.png`,
  `site/img/run-setup.png`
- Create: `docs/release-notes/deadline-reminders.md` (as `past-courses.md`)
- Delete: `docs/backlog/scheduled-reminders-and-teacher-summary.md`
- Test: `site/tests/*.mjs`

- [ ] **Step 1: April design §7.** Replace the "Soft", "Hard" and "Resubmission deadline approaching" and
  "Teacher summary" rows with the three emails as built, and the scheduler line with the hourly look.
- [ ] **Step 2: Website,** plain words. Students: one reminder 3 days before the report is due, 2 days before a
  revised one, only if the group has not handed in. Teachers: what the summary says and when; a moved deadline
  sends again. Running: Settings and Set up have the time zone, and why to set it.
- [ ] **Step 3: New pictures** with `site/tools/capture.py`, made-up data only. Look at both, and
  make their alt texts in `running.html` name the time zone.
- [ ] **Step 4: Release note:** the three emails, the date in the two old ones, and "choose your time zone in
  Settings after the update".
- [ ] **Step 5: Run** `node --test site/tests/*.mjs` from the repo root. Expected: PASS.
- [ ] **Step 6: A review of the whole branch** (Opus, then Codex), the owner's OK, commit
  `docs(emails): deadline reminders on the website and in the release note`.
