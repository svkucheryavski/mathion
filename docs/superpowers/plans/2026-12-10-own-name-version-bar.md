# Own name + version bar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove Disable/Enable/Delete from inside a version, let every signed-in user change their own name
from the header, and show emails where teacher views name a person by name alone.

**Architecture:** Frontend-only change for the version bar; a tightened `PATCH /api/auth/me` plus a new
header dialog for the name; a race-safe roster name fill; the dashboard user reference gains `email`, shown as
a tooltip in the progress grid and as a second muted line in the item dialog and submission cards.

**Tech Stack:** FastAPI + SQLAlchemy 2 + Pydantic 2 (Postgres), Svelte 5 + Vitest, plain HTML site.

**Spec:** `docs/superpowers/specs/2026-12-10-own-name-version-bar-design.md`

## Global Constraints

- No new dependencies (backend or frontend). Svelte 5 runes only; component tests use mount/unmount/flushSync.
- Name rule (own name): trimmed, 1–200 characters, no characters from `_CONTROL_CHARS` (`[\x00-\x1f\x7f]`);
  empty is refused with a message, never stored.
- Edits open modal dialogs in the same tab; one field, Cancel / Save.
- Student screens work at 400px; the header name keeps its ellipsis.
- Code comments: one short plain line.
- Commands (from the repo root):
  - backend file(s): `backend/.venv/bin/python -m pytest -q -p no:cacheprovider backend/tests/<file>.py`
  - backend suite: `cd backend && .venv/bin/python -m pytest -q -p no:cacheprovider`
  - frontend file(s): `cd frontend && npm test -- src/tests/<file>` (sets `TZ=Europe/Copenhagen`)
  - frontend suite: `cd frontend && npm test` — green = exit 0 and no "Errors"/"Unhandled" line
  - `cd frontend && npm run check`; gate: `zsh frontend/scripts/visual-refresh-gate.sh` → `ALL PASS`
- Per task: Opus + Fable review the uncommitted diff until both are clean, then Codex, then the owner's OK,
  then commit. Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- No VoiceOver steps per task; the new screen-reader checks go to `docs/backlog/beta-voiceover-pass.md`
  (Task 4, last step).

## Review Focus

- A user saves a name made of spaces, or a pasted name with a tab: the dialog shows the message; nothing
  is stored (Task 2 + 3 tests).
- `PATCH /api/auth/me` with `{}` or an extra field (`email`, `is_superuser`): 422, nothing changes (Task 2).
- After Save, Authoring and Teaching stay in the header (the answer carries the role flags) (Task 2 + 3).
- A roster import and a self-rename at the same moment: the chosen name survives (Task 2, interleave test).
- Two students with the same name in one run: the progress grid's tooltip, row header and cell labels, the
  item dialog's name and the cards all carry the email (Task 4).

---

### Task 1: Version bar — Archive only

**Files:**
- Modify: `frontend/src/pages/editor/VersionEditPage.svelte` (bar `:820-840`, transition/delete code
  `:596-703`, banner `:760`, `deleteVersion as deleteVersionOn` import `:4`)
- Modify: `frontend/src/lib/versionPermissions.ts` (drop `canDisable`, `canEnable`, `canDeleteVersion`)
- Test: `frontend/src/tests/VersionEditPage.svelte.test.ts`, `frontend/src/tests/versionPermissions.test.ts`
- Gate: `frontend/scripts/visual-refresh-gate.sh` pins at `:4082-4096` (`.state-actions`), `:4104-4108`
  (Delete button markup), `:6770-6773` (`version-disable`/`version-enable` lines)

**Interfaces:** Produces nothing used by later tasks.

- [ ] **Step 1: Rewrite the bar tests first.** The fixture's default version is a draft (`:42`), which now
  has no bar.
  - Bar labels by state: `published` → `[['Archive', 'secondary']]`; `created`, `archived` and disabled →
    no `.state-actions` element.
  - `[data-action="version-disable"]`, `-enable`, `-delete` never exist in any state.
  - Banner (`:169`): `This version is disabled — editing is not allowed. Enable it in the version list.`;
    the link text is `version list`, its `href` is the course's version list path (the course link's).
  - The bar stays while an Archive question is open even after the tree reloads to `archived`
    (`VersionEditPage.svelte:634-648`): `.state-actions .inline-confirm` still present.
  - After a confirmed Archive the bar is gone and focus is on `[data-action="course-link"]` (replaces the
    `trigger('disable')` focus expectation at `:872-884`).
  - Every other `.state-actions` use on a non-published version becomes an absence check or moves to a
    published version, keeping its behaviour with Archive: the inert check (`:1872`), the co-admin greyed
    bar (`:1020-1050`, now `[['Archive', true, tip]]` for a published version), the dirty suffix (`:910`),
    Cancel while the bar is disabled (`:929`), the version-switch withdraw (`:1006`), "another refusal"
    (`:1108`), a late answer after a version switch (`:1139`), and the helpers at `:830-835`, `:2225-2229`.
  - Tests of the removed Disable/Enable/Delete flows are deleted.
  - `versionPermissions.test.ts`: the three removed fields are no longer asserted.
- [ ] **Step 2: Run, expect failures.**
  `cd frontend && npm test -- src/tests/VersionEditPage.svelte.test.ts src/tests/versionPermissions.test.ts`
  Expected: FAIL on the new label, banner, focus and absence assertions.
- [ ] **Step 3: Implement.**
  - Bar renders only `{#if perms.canArchive || barAsk.open}`; keeps `bind:this={barEl}` and the `inert` attach.
  - Remove Disable, Enable, Delete buttons and the code only they use (the `disable`/`enable` branches of
    `transition`, `deleteVersion`, the `deleteVersionOn` import); Archive works as now.
  - Banner: the new sentence; "version list" is an `<a>` to the version list with `routeClick`.
  - `versionPermissions.ts`: remove the three fields and their lines.
- [ ] **Step 4: Run the file tests, `npm run check`, the frontend suite.** Expected: PASS, check 0 errors.
- [ ] **Step 5: Gate pins** — update the three pin groups to the new markup; gate → `ALL PASS`.
- [ ] **Step 6: Browser check (agent-browser, dev servers on 127.0.0.1):** a published version shows only
  Archive; a draft shows no bar and no stray top border; the banner link opens the version list; after
  Archive, focus is on the course link.
- [ ] **Step 7: Review, owner OK, commit** `feat(editor): keep only Archive in the version bar`

### Task 2: Own name — server

**Files:**
- Modify: `backend/mathion/schemas.py` (replace `UserUpdate` `:269`; `RunStudentBatchRow` `:567-575`;
  new `clean_import_name` near `_panel_person_name` `:1202`)
- Modify: `backend/mathion/api/auth.py` (`update_profile` `:210-216`)
- Modify: `backend/mathion/api/run_roster.py` (`:5` import, `:233-236`)
- Test: `backend/tests/test_auth.py`, `backend/tests/test_run_roster.py`, `backend/tests/test_concurrency_batch.py`

**Interfaces:**
- Produces: `PATCH /api/auth/me` body `OwnNameUpdate {full_name: str}` (required, `extra="forbid"`) →
  `UserResponse` with `has_course_admin`, `has_run_teacher`, `has_main_admin` set. A refused name is a 422
  whose `detail[0]["msg"]` is `Value error, <sentence>`, the sentence one of `Enter your name`,
  `A name is at most 200 characters`, `A name can't contain line breaks or tabs`.
- Produces: `RunStudentBatchRow.name` cleaned by `clean_import_name`.

- [ ] **Step 1: Tests (`test_auth.py`).** Red today:
  - `test_own_name_saved_trimmed`: `"  Anna Berg  "` → 200, `full_name == "Anna Berg"`, flags in the answer.
  - `test_own_name_answer_has_flags`: a course admin renames → `has_course_admin is True` in the answer.
  - `test_own_name_refuses_empty`: `""` and `"   "` → 422, `detail[0]["msg"] == "Value error, Enter your name"`;
    DB unchanged.
  - `test_own_name_refuses_long_and_control`: 201 chars → 422; `"A\tB"` → 422; DB unchanged.
  - `test_own_name_body_strict`: `{}` → 422; `{"full_name": "X", "email": "x@y.z"}` → 422; DB unchanged.

  Guard (passes today; must fail on a route without `get_current_user`'s CSRF check):
  - `test_own_name_needs_csrf`: no `X-Requested-With` → 403.
  - Keep `test_api_update_profile`.
- [ ] **Step 2: Tests (roster).**
  - `test_batch_cleans_imported_name` (`test_run_roster.py`, red today): `"  Anna\tBerg \n"` → stored
    `"Anna Berg"`; `" \t "` → no name, row status `added`; `"A\x00B"` → `"A B"`, row `added`.
  - `test_batch_fills_name_only_when_empty` (guard, passes today; must fail on an UPDATE without
    `full_name IS NULL`): nameless account gets the row's name; a named account keeps its name; both read
    back with a fresh query.
  - `test_batch_keeps_name_saved_meanwhile` (`test_concurrency_batch.py`, red today): an account that exists
    before the batch, without a name; patch `advisory.interleave_hook` so at `batch_between_users` another
    session sets `full_name = "Chosen"` and commits; the batch row carries `"Imported"`; afterwards a fresh
    query reads `"Chosen"`.
- [ ] **Step 3: Run, expect the red ones to fail.**
  `backend/.venv/bin/python -m pytest -q -p no:cacheprovider backend/tests/test_auth.py backend/tests/test_run_roster.py backend/tests/test_concurrency_batch.py`
- [ ] **Step 4: Implement.**
  - `OwnNameUpdate` in `schemas.py`: `model_config = ConfigDict(extra="forbid")`, `full_name: str`; a
    `@field_validator("full_name")` calls `_panel_person_name` and raises `ValueError("Enter your name")`
    when it returns `None`. Remove `UserUpdate` (no other user).
  - `update_profile(data: OwnNameUpdate, …)`: set `user.full_name`, commit, return
    `_user_response_with_flags(db, user)`.
  - `clean_import_name(v: str | None) -> str | None` next to `_panel_person_name`: `None` → `None`, else
    `re.sub(r"[\x00-\x1f\x7f]+", " ", v).strip() or None`. Called from a `@field_validator("name")` method on
    `RunStudentBatchRow`, like `normalize_email` (`:572-575`); `max_length=200` stays on the field.
  - `run_roster.py`: add `update` to the `sqlalchemy` import; the guard becomes `if row.name:` and the
    assignment becomes
    `db.execute(update(User).where(User.id == target.id, User.full_name.is_(None)).values(full_name=row.name).execution_options(synchronize_session=False))`
    followed by `db.expire(target, ["full_name"])`, in the same place (after the conflict check, inside `sp`).
- [ ] **Step 5: Run the file tests, then the backend suite.** Expected: all pass.
- [ ] **Step 6: Review, owner OK, commit** `feat(auth): users change their own name; roster fill keeps it`

### Task 3: Own name — header dialog

**Files:**
- Create: `frontend/src/components/chrome/OwnNameDialog.svelte`
- Modify: `frontend/src/components/chrome/AppHeader.svelte` (`.name` span → button)
- Test: `frontend/src/tests/OwnNameDialog.svelte.test.ts` (new), `frontend/src/tests/AppHeader.svelte.test.ts`
- Gate: pins on `AppHeader.svelte`'s `.name` rule and element list (`visual-refresh-gate.sh:4672-4681`)

**Interfaces:**
- Consumes: Task 2's `PATCH /api/auth/me` → `User`.
- Produces: `OwnNameDialog` props `{ onClose: () => void }`; on success it sets `session.user` to the answer
  and calls `onClose`.

- [ ] **Step 1: Failing tests.**
  - Header: the name (or the email when no name) is a `<button>`; its visible text is the name, followed by
    hidden text `, change your name` in the global `.vh` class (`styles/base.css:47`); clicking it opens a
    dialog titled `Your name`; the text keeps the ellipsis rule.
  - Dialog: field `Name` filled with the current name (empty when none), `maxlength="200"`.
  - Save rules, in this order: an empty trimmed value always shows `Enter your name` and sends nothing
    (tested for a named user typing `"   "` and for a nameless user saving the empty field); a non-empty
    trimmed value equal to the current name blocks Save (`aria-disabled`, no request).
  - Save with `" Anna Berg "` sends `PATCH /api/auth/me` `{"full_name": "Anna Berg"}` (trimmed) through the
    api client; then the header shows the answer's `full_name`, the dialog closes and focus returns to the
    header button.
  - A 422 with the real shape
    `{ detail: [{ type: 'value_error', loc: ['body', 'full_name'], msg: "Value error, A name can't contain line breaks or tabs" }] }`
    shows `A name can't contain line breaks or tabs` in the dialog and keeps it open; a network failure
    (fetch rejects with a `TypeError`) shows `Could not reach server. Check your connection.` (from
    `failureText`).
  - Cancel and Escape close without a request; the field and buttons lock while saving.
- [ ] **Step 2: Run, expect failures.**
  `cd frontend && npm test -- src/tests/OwnNameDialog.svelte.test.ts src/tests/AppHeader.svelte.test.ts`
- [ ] **Step 3: Implement** `OwnNameDialog.svelte` with `Modal` (`labelledby`, `header`/`footer` snippets as in
  `EditSiteNameDialog.svelte`, width 480 — Modal clamps to the window). Error text:
  `e.validationErrors()?.[0]?.msg?.replace(/^Value error, /, '')`, falling back to
  `failureText(e, 'Could not save your name.')`, as `CourseAdminsModal.svelte:72` does. Header button opens it.
- [ ] **Step 4: Run the file tests, `npm run check`, the frontend suite, the gate (pins updated).** → PASS.
- [ ] **Step 5: Browser check (agent-browser, dev servers on 127.0.0.1):** rename as a student at 400px and
  as an admin at 1280px; the dialog fits at 400px; the header updates; Authoring/Teaching stay.
- [ ] **Step 6: Review, owner OK, commit** `feat(header): change your own name`

### Task 4: Email in teacher views

**Files:**
- Modify: `backend/mathion/api/dashboard.py` (`_serialize_user_ref` `:245`, `_serialize_submission`,
  `_serialize_evaluation`, queries `:303`, `:409`, `:423` select `User.email`; `:345` reads the loaded
  evaluator's `email`)
- Modify: `frontend/src/lib/dashboards.ts` (`submitted_by`/`evaluated_by` gain `email: string`)
- Modify: `frontend/src/components/runs/RunProgressTab.svelte` (`cellAriaLabel` `:317-327`, row header `:473-477`)
- Modify: `frontend/src/components/runs/DashboardSidePanel.svelte` (title `:690-710`, `labelledby` `:896`,
  `evaluationCard` snippet `:732` (`evaluated` type), evaluation calls `:740`, `:930`, `:935`)
- Modify: `frontend/src/components/runs/SubmissionCards.svelte` (`evaluatedLine` `:21-25`, By row `:40`,
  `evaluationContent` `:61-71`), `frontend/src/components/runs/SubmissionThreadEntry.svelte` (`:9`, `:49`),
  `frontend/src/tests/support/SubmissionCardsHarness.svelte` (`:11-14`, `:20`: `evaluated` type)
- Test: `backend/tests/test_dashboard_submission_thread.py`, `backend/tests/test_dashboard_mini_projects.py`;
  `frontend/src/tests/RunProgressTab.svelte.test.ts`, `DashboardSidePanel.svelte.test.ts`,
  `SubmissionCards.svelte.test.ts`, `SubmissionThreadEntry.svelte.test.ts`, `RunSubmissionTab.svelte.test.ts`
- Gate: pins on `.name-box` (`:5058`), `.sp-title`/`.sp-sub` (`:5474-5475`), `.sc-rows` (`:5525`)

**Interfaces:**
- Produces: dashboard user ref `{ user_id: number, full_name: string | null, email: string } | null`.
- Produces: `evaluatedLine(ev) -> { text: string; email: string | null }` — `text` is `"{name or email} · {when}"`,
  `email` is set only when the evaluator has a name; `evaluationContent(ev, evaluated: { text; email })`
  renders `text` and, when `email`, a muted second line. The interim `'You · Just now'` (`:935`) becomes
  `{ text: 'You · Just now', email: null }`.

- [ ] **Step 1: Failing tests.**
  - Backend: thread `submitted_by.email`/`evaluated_by.email` (`test_dashboard_submission_thread.py`) and
    `latest_submission.submitted_by.email`/`latest_evaluation.evaluated_by.email`
    (`test_dashboard_mini_projects.py`, near `:226`) equal the users' emails.
  - Progress grid, named student: `.pg-name` has `title` = email; `.name-box` holds a `.sr-only` sibling with
    text ` {email}`; the `<th>` still has one child; `cellAriaLabel` starts `Anna Berg, {email}, …`.
    Nameless student: no `title`, no hidden span, the label names the email once (existing test stays).
  - Item dialog, named student: its accessible name (joined text of every id in `aria-labelledby`) is
    `Anna Berg {email}` and a muted line shows the email; the `:429` test follows the new name.
  - Cards: named submitter → name plus muted email line; nameless → email once (replaces `'3 · —'` at
    `SubmissionCards.svelte.test.ts:118`); evaluator the same through `evaluatedLine`.
  - Fixtures with `submitted_by`/`evaluated_by` in the five frontend test files gain `email`.
- [ ] **Step 2: Run, expect failures.**
  `backend/.venv/bin/python -m pytest -q -p no:cacheprovider backend/tests/test_dashboard_submission_thread.py backend/tests/test_dashboard_mini_projects.py`
  and `cd frontend && npm test -- src/tests/RunProgressTab.svelte.test.ts src/tests/DashboardSidePanel.svelte.test.ts src/tests/SubmissionCards.svelte.test.ts src/tests/SubmissionThreadEntry.svelte.test.ts src/tests/RunSubmissionTab.svelte.test.ts`
- [ ] **Step 3: Implement** as the Interfaces and tests say (`.sr-only` already exists in `RunProgressTab.svelte`).
- [ ] **Step 4: Full checks:** backend suite, frontend suite, `npm run check`, gate (pins updated).
- [ ] **Step 5: Browser check (agent-browser):** progress grid hover shows the email; row height unchanged;
  item dialog and cards show the email line.
- [ ] **Step 6:** Add to `docs/backlog/beta-voiceover-pass.md`: the header name button; the grid row header
  with the hidden email (and whether the `title` is read twice); the item dialog's name.
- [ ] **Step 7: Review, owner OK, commit** `feat(teaching): show emails where teachers see a name alone`

### Task 5: Website

**Files:** `site/learning.html`, `site/authoring.html` (`:97`), `site/index.html` (`:48`),
`site/img/gallery-editor.png`

- [ ] **Step 1:** Learning page, "Signing in" section: one plain sentence: "To change your name, click it at
  the top of the page."
- [ ] **Step 2:** Editor picture alts: `site/authoring.html:97` ends "At the bottom is the button Archive.";
  `site/index.html:48` ends "…and a button to archive it." (the rest of each alt unchanged).
- [ ] **Step 3:** Retake the picture as `site/README.md:26-40` says: stop the dev servers, then
  `python3 -I site/tools/capture.py --apps .superpowers/sdd/2026-11-29-project-website/apps --only gallery-editor.png`; compare with the old
  picture; it shows only Archive in the bar.
- [ ] **Step 4:** `node --test site/tests/` and `sh site/tests/publish.test.sh` → pass.
- [ ] **Step 5: Review, owner OK, commit** `docs(site): own name and the version bar`. Publish only with the
  next release.
