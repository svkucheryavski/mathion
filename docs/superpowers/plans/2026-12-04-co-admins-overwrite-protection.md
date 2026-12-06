# Co-admins, part 2: overwrite protection — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When two people write the same course, nobody overwrites or deletes the other's change
without being told. A person working alone never gets a question.

**Architecture:** Items, blocks, sequences and versions gain a change number, with who made the last
change and when, and the same for the last change by someone else. Each write after the version's write
lock raises the numbers. A checked write carries the number the browser showed (the base) in a request
header, and the server refuses it with status 412 when someone else changed the unit after that base. The
editor sends the base through one helper module and answers a 412 with an in-place question: Reload ·
Keep mine · Cancel, or Delete anyway / Publish anyway.

**Tech Stack:** FastAPI + SQLAlchemy + PostgreSQL + Alembic (pytest); Svelte 5 runes + TypeScript (vitest +
jsdom); `frontend/scripts/visual-refresh-gate.sh`.

**Spec:** `docs/superpowers/specs/2026-12-03-co-admins-design.md`: Goals (overwrite protection),
Anti-goals, Constraints, R2's discard paragraph and Part 2 (P1 to P6, "Files this touches", "Left to the
builder"). P1's two rules decide every case this plan does not name.

## Global Constraints

- Branch `feat/co-admins`, local. No push. Merged into main only after this plan and its final review.
- Starts after the roles plan's fix pass is committed (it waits for Fable, then Codex). Line numbers are
  as of that commit; a later task finds its place by function or component name.
- No new dependencies, backend or frontend. Svelte 5 runes only. PostgreSQL only.
- Component tests use `mount` / `unmount` / `flushSync` from `svelte`, and `settle()` from
  `./support/settle`.
- Code comments: one short plain line.
- App CSS in px. Every CSS rule this plan adds is pinned in `frontend/scripts/visual-refresh-gate.sh` in
  the same task and `EXPECTED_CHECKS` is bumped. A new rule goes at the END of its style block and never
  shares a selector list with a pinned rule (the minifier merges identical adjacent rules, and the gate
  reads exact selectors).
- `content_updated_at` and every `updated_at` column stay exactly as they are.
- The course archive does not change: the numbers are never written to it (owner rule 2026-11-28).
- A course with one admin behaves as today: no question can ever appear, nothing is slower.
- A request without a base is not compared (old tabs, scripts, every existing test). The import builds
  are the one exception: their base is 0, fixed on the server.
- Exact names: request header `X-Mathion-Base`; status 412; `error_code` `changed_elsewhere`; fallback
  detail `Someone else changed this meanwhile.`
- Exact strings (spec P4): `<Name> changed this item 5 minutes ago.` · `… Delete anyway?` ·
  `… Publish anyway?` · buttons `Reload`, `Keep mine`, `Cancel`, `Delete anyway`, `Publish anyway` · the
  confirm sentence `<Name> changed it 1 hour ago.` The time part is `lastActiveText`
  (`frontend/src/lib/relativeTime.ts`). The name is the full name, else the email, else `Someone` (account
  gone).
- Backend tests: `cd backend && .venv/bin/python -m pytest -q -x -p no:cacheprovider <files>`; whole suite
  without `-x`. Never two test runs at once. Always the `.venv` interpreter.
- Frontend: `cd frontend && npm test` (the WHOLE suite each frontend task: untyped mocks escape
  `npm run check`), `npm run check` (0 errors). Green = exit 0 and no `Errors` / `Unhandled` line.
- Each task: tests first; the owner's review loop on the uncommitted diff (Opus + Fable until both clean
  on the same state, then Codex), then the commit, then the owner's OK before the next task. Commits end
  with the session's `Co-Authored-By` trailer.
- Dev servers on 127.0.0.1 only. Work stays inside the repository directory.

## Calls made in this plan (for the owner to check)

1. **How the number travels:** a request header, `X-Mathion-Base`, on every method including DELETE.
   "Changed elsewhere" is status 412 with `error_code: "changed_elsewhere"` (the spec's suggestion).
2. **Unit words in the question:** item → "this item", block → "this block", sequence → "this
   sequence", version settings → "the version settings", whole version → "this version".
3. **The three buttons:** Reload, Keep mine, Cancel, in that order, Cancel focused as today. Keep mine is
   red (it replaces someone's work). Reload looks like Cancel and has the tip "Shows their version. What
   you typed here and did not save is lost."
4. **The confirm sentence goes last:** `Delete "Intro"? This cannot be undone. Lars Holm changed it 1
   hour ago.`
5. **Discard tells why it kept a draft.** The server's "kept" answer says `built` or `changed` and, for
   `changed`, who and when. The import windows say:
   - refused build: `Lars Holm changed this draft 5 minutes ago, so the import stopped and the draft was
     kept. Start the import again.`
   - Delete draft refused because someone else changed it: `Lars Holm changed this draft 5 minutes ago,
     so it was kept.`
   - the same, changed by the importer: `You changed this draft, so it was kept.`
   - built: today's sentence.
6. **"A request is running" (P5)** is one counter in `lib/api.ts` of requests on their way (any method).
   "Nothing open" is read from the page: no `[role="dialog"]`, no `.inline-confirm`, no `.acc-row.renaming`
   in the document, and the page's dirty registry clean (the inline add-block and add-sequence fields are
   only there). It covers every window and question, present and future, without a list to keep.
7. **A save that changes nothing raises the number** (spec: simplest, errs safe). A settings save with
   no field returns early today and still raises nothing.
8. **The versions list carries the number for main admins and co-admins only**; a teacher's list does
   not.

## Review Focus

1. **Rows from before the upgrade** (number 0, no writer, no time). The first person to change one is
   never asked; the next person is asked about the first; no confirm sentence appears for a row nobody
   has changed since the upgrade (Tasks 1 and 9).
2. **A writer whose account was deleted.** The question and the confirm sentence say `Someone`; Rule 1
   treats the empty "who" as another person, also for the caller's own earlier changes made under the
   deleted account (Tasks 1 and 5).
3. **The thing is deleted while its question is open.** Keep mine or Delete anyway gets a 404: today's
   "gone" message, the item window stays open with the text, the tree reloads when the window closes; a
   row action reloads the tree at once (Task 7).
4. **The version changes state, or the person loses the role, while a question is open.** Keep mine or
   Publish anyway gets a 409 or 403: the existing handling runs (message, tree reload), not a new question,
   and the question is gone (Tasks 7 and 9).
5. **Clocks.** A change time slightly in the future (server ahead of the laptop) reads "just now"; a
   change over a year old reads "1 year ago" (Task 5).

---

### Task 1: Change numbers on the server

**Files:**
- Create: `backend/mathion/api/change_marks.py`
- Create: `backend/alembic/versions/<12hex>_change_numbers.py` (down_revision `b3f7c1a9e5d2`)
- Modify: `backend/mathion/models.py` (`CourseVersion`, `Block`, `Sequence`, `Item`)
- Modify: `backend/mathion/main.py` (exception handler next to the one at `:167`)
- Test: `backend/tests/test_change_marks.py`

**Interfaces:**
- Produces, columns. On `items`, `blocks`, `sequences` and `course_versions` (there: the version
  settings unit): `change_no` int NOT NULL server_default 0; `changed_by_id` FK users ON DELETE SET NULL;
  `changed_at` timestamptz NULL; `other_change_no` int NULL; `other_changed_by_id` FK users SET NULL;
  `other_changed_at` timestamptz NULL. On `course_versions` also the whole-version unit, the same six with
  the prefix `tree_` (`tree_change_no`, …, `tree_other_changed_at`). One mixin for the unprefixed six.
- Produces, in `change_marks.py`:
  - `BASE_HEADER = "X-Mathion-Base"`, `CHANGED_ELSEWHERE = "Someone else changed this meanwhile."`,
    `TREE = "tree_"`, `Unit = Literal["item", "block", "sequence", "settings", "version"]`.
  - `read_base(request: Request) -> int | None`: a dependency. Missing header → None. Not a whole number
    in 0..2^31-1 → 400 `Bad X-Mathion-Base header`.
  - `record_creation(row, user_id: int, now: datetime, prefix: str = "") -> None`: the creator is the last
    writer at number 0.
  - `record_change(row, user_id: int, now: datetime, prefix: str = "") -> None`: if `user_id` is the last
    writer (non-null and equal), only `changed_at` moves; otherwise the old last facts (by, at, number)
    become the "other" facts and the caller becomes the last writer. The number goes up by one in both
    cases.
  - `class Changer(NamedTuple): by_id: int | None; at: datetime | None; no: int` (`no` = the unit's current
    number).
  - `changed_after(row, base: int, user_id: int, prefix: str = "") -> Changer | None`: Rule 1. None when
    `change_no <= base`. Otherwise, if the last writer is not the caller (an empty "who" is never the
    caller) → that last writer. If it is the caller: the "other" writer when `other_change_no > base`, else
    None (a NULL `other_change_no` counts as no other change). The returned `at` is the time of the
    reported person's change.
  - `check_base(db, row, base: int | None, user_id: int, unit: Unit, prefix: str = "") -> None`: a base
    that is not an `int` → return (None, and the `Depends` object a test's direct route call leaves in
    place). A `Changer` → look up its name, `db.rollback()`, raise `ChangedElsewhere(unit, by=<name or
    None>, at, no)`.
  - `person_name(user: User | None) -> str | None`: `full_name or email`; None for no user.
  - `class ChangedElsewhere(Exception)`; `main.py` turns it into `JSONResponse(412, {"detail":
    CHANGED_ELSEWHERE, "error_code": "changed_elsewhere", "unit": unit, "by": by, "at": iso, "no": no})`.
  - `mark_json(row, names: dict[int, str], prefix: str = "") -> dict`: `{"no", "by_id", "by", "at"}`, with
    `by` from `names` (None when the account is gone or never recorded).
  - `names_for(db, rows, prefixes) -> dict[int, str]`: one query for every writer id the rows name.

- [ ] **Step 1: Write the failing tests** in `test_change_marks.py`, on ORM rows of a seeded draft (no
  routes yet):
  - `test_record_change_moves_last_to_other_only_on_a_new_person`: A, B, A → last A at 3, other B at 2;
    A, A → last A at 2, other unset.
  - `test_changed_after_orders` parametrized over the spec's orders and bases, expected reported person:
    A B A (A asks base 0 → B; base 2 → None; B asks base 1 → A); A B C (A base 0 → C; C base 1 → B; C
    base 2 → None); A B A B (B base 2 → A; A base 3 → B; B base 3 → None).
  - `test_a_deleted_writer_is_someone_else`: A changes, A's account is deleted (SET NULL) → A's next
    request with base 0 is asked, `by_id` None.
  - `test_a_row_from_before_the_upgrade`: number 0, no writer → A with base 0 is not asked; then B with
    base 0 is asked about A.
  - `test_the_creator_alone_is_never_asked`: A creates the row (`record_creation`), changes it twice, then
    asks with base 0 → None (no "other" writer yet).
  - `test_tree_prefix_is_its_own_unit`: a settings change and a tree change on one version row move
    independently.
  - `test_read_base`: missing → None; `"7"` → 7; `"-1"`, `"x"`, `"2147483648"` → 400.
  - `test_changed_elsewhere_answer`: a dummy route raising `ChangedElsewhere` answers 412 with exactly the
    keys above.
- [ ] **Step 2: Run them.** Expected: FAIL (module missing).
- [ ] **Step 3: Write the model mixin, the migration and `change_marks.py`.** Existing rows get 0 and
  NULLs. The migration's downgrade drops the 30 columns.
- [ ] **Step 4: Run** `test_change_marks.py` and `tests/test_pg_schema_gates.py`. Expected: PASS (no drift,
  every FK SET NULL).
- [ ] **Step 5: Run the whole backend suite.** Expected: all pass.
- [ ] **Step 6: Commit** `feat(overwrite): change numbers on the server`.

### Task 2: Every authoring write raises the numbers

**Files:**
- Modify: `backend/mathion/api/blocks.py`, `items.py`, `questions.py`, `versions.py`,
  `version_clone.py`, `archive/importing.py` (`write_archive`), `olx/apply.py` (`apply`),
  `api/archive_import.py` and `api/olx_import.py` (the build routes get the user)
- Test: `backend/tests/test_change_numbers.py`; update the direct calls the new `user_id` breaks:
  `backend/tests/test_version_clone.py` (`clone_version_content`, `:170`) and `backend/tests/test_olx_routes.py`
  (seven `apply(...)` calls)

**Interfaces:**
- Consumes: Task 1's `record_change`, `record_creation`, `TREE`.
- Produces: `raise_numbers(version, unit_row, user_id: int, now: datetime) -> None` in `change_marks.py`
  (unit row may be None; always raises the tree after the unit). `clone_version_content(db, source, new,
  user_id: int)` (new parameter). Both build routes take `user: User = Depends(get_current_user)` and pass
  `user.id` into `write_archive(..., user_id)` and `apply(..., user_id)`.

What raises what (spec P2), each after `lock_draft`, in the route's transaction:

| Route | Unit raised | Tree |
|---|---|---|
| update_block, update_sequence, update_item | that unit | yes |
| create, update, delete, reorder of questions and options | the item | yes |
| update_version (settings, when it has a field) | settings | yes |
| create_block, create_sequence, create_item | new row: `record_creation` | yes |
| delete_block, delete_sequence, delete_item; the three reorders above items | — | yes |
| archive and Open edX build | settings; new rows: `record_creation` | yes |
| create_version, duplicate_version | new version (its settings six AND its `tree_` six) and every copied row: `record_creation` by the caller | no (0) |
| publish, archive, revert, disable, enable, render, delete_version, asset upload and delete, archive files, discard, the checks | nothing | no |

- [ ] **Step 1: Write the failing tests** in `test_change_numbers.py`. Reuse `_tree` and `WRITES` from
  `tests/test_concurrency_draft_lock.py` (import them):
  - `test_every_write_raises_the_tree` parametrized over `WRITES` plus `version_settings`: the version's
    `tree_change_no` is +1, `tree_changed_by_id` is the caller.
  - `test_unit_writes_raise_their_unit` for update_item, update_block, update_sequence, a question
    update and delete, an option create, update, delete and reorder, a question reorder (item +1), settings.
  - `test_created_rows_name_their_creator_at_zero`: block, sequence, item.
  - `test_a_copy_starts_at_zero_with_the_copier`: duplicate and create-with-copy as a co-admin; every
    copied row and the new version: number 0, writer = the co-admin; the source version unchanged.
  - `test_state_changes_and_files_raise_nothing`: publish, archive, revert, disable, enable, render, an
    asset upload and delete.
  - `test_builds_raise_the_draft`: archive and Open edX build → tree ≥ 1 and settings +1, writer = the
    importer; built rows at 0 with the importer.
  - `test_the_archive_carries_no_numbers`: after changes by two people, the downloaded archive holds none
    of the new column names and uploads again (the round-trip rule); in the new draft the built rows are
    at 0 by the importer and the tree is raised by the build only, whatever the numbers of the source.
  - `test_every_authoring_write_route_is_covered`: walk the app's routes (as
    `tests/test_co_admin_run_access.py::all_routes`); the non-GET routes under `/api/versions/`,
    `/api/blocks/`, `/api/sequences/`, `/api/items/`, `/api/questions/`, `/api/options/`, `/api/assets/`,
    plus `POST /api/courses/{course_id}/versions`, equal the routes this file raises ∪ its short list of
    routes that raise nothing by design ∪ the two student routes (`POST /api/items/{item_id}/submit`,
    `POST /api/items/{item_id}/track`). A new write route fails here until it is classified.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Write `raise_numbers` and call it** in each route of the table as the LAST write before
  the commit or `commit_delete`, so the version row is still written last (lock order, `versions.py:169`,
  `tests/test_write_order.py`). Time: one `now` per request.
- [ ] **Step 4: Run** the new file, `test_version_clone.py`, `test_version_duplicate.py`,
  `test_archive_import_build.py`, `test_olx_routes.py`. Expected: PASS.
- [ ] **Step 5: Whole backend suite.** Expected: all pass.
- [ ] **Step 6: Commit** `feat(overwrite): every authoring write raises the numbers`.

### Task 3: The checks

**Files:**
- Modify: `backend/mathion/api/items.py`, `blocks.py`, `questions.py`, `versions.py`,
  `olx/apply.py` (`lock_empty_draft` split, `apply`), `api/archive_import.py` and `archive/importing.py`
  (the build's own lock path, NOT `lock_archive_draft` as `store_archive_file` uses it: file uploads stay
  unchecked)
- Test: `backend/tests/test_changed_elsewhere.py`; the existing direct route calls in
  `test_concurrency_draft_lock.py`, `test_concurrency_version_info.py` and `test_concurrency_options.py`
  must keep passing unchanged (see the `check_base` rule below)

**Interfaces:**
- Consumes: `read_base`, `check_base`, `TREE` (Task 1); `raise_numbers` (Task 2).
- Produces: the server behaviour the editor relies on: these routes take `base: int | None =
  Depends(read_base)` and call `check_base` after the lock, the re-read and the role check, before any
  change.

| Route | Unit |
|---|---|
| PATCH /api/items/{id}; DELETE /api/items/{id} | item |
| PATCH and DELETE /api/questions/{id}; PATCH and DELETE /api/options/{id} | item |
| POST /api/questions/{id}/options, only when `is_correct` and the question is single choice | item |
| PATCH and DELETE /api/blocks/{id} | block |
| PATCH and DELETE /api/sequences/{id} | sequence |
| PATCH /api/versions/{id} | settings |
| POST /api/versions/{id}/publish; DELETE /api/versions/{id} | version (`TREE`) |
| archive and Open edX build | version (`TREE`), base 0 fixed on the server, the header ignored |

- [ ] **Step 1: Write the failing tests** with `co_admin_course` (`main_client`, `co_client`). One table
  `CHECKED` (name → method, URL maker, body, unit) for every row above but the builds; each test is
  parametrized over it. Two rows are special: Publish raises no number (it goes through and the numbers
  stay), and Delete version is main-only, so there the co-admin makes the change and the main admin sends
  the old base:
  - `test_nothing_changed_after_the_base_goes_through`: base = current number → 2xx; the unit's number +1
    (a delete of an item, block or sequence: the row is gone and the tree +1; Delete version: the
    version is gone); last writer = caller.
  - `test_someone_else_changed_it_is_refused`: main changes the unit, co sends the old base → 412, body
    `{"error_code": "changed_elsewhere", "unit", "by": "Main Admin", "at", "no"}`, nothing changed
    (content and numbers as before).
  - `test_only_the_caller_changed_it_goes_through`: co changes it twice, then sends the first base → 2xx.
  - `test_no_base_is_not_compared`: main changes it, co sends no header → 2xx.
  - `test_keep_mine_with_the_named_number_goes_through`: after a 412, the same request with `no` → 2xx.
  - `test_two_people_add_the_first_correct_answer`: both with base N on a single-choice question with no
    options → the second gets 412; a plain wrong answer added with an old base is not refused.
  - `test_same_base_one_person_both_go_through` and `test_same_base_two_people_one_goes_through`: two
    threads with the `concurrency` fixture calling `update_item(..., base=N)` directly, as
    `test_concurrency_draft_lock.py:162` does; the refused one raises `ChangedElsewhere`.
  - `test_build_refused_when_someone_else_changed_the_draft` (archive and Open edX): co creates the
    draft, main saves its settings during the upload → build 412 naming Main Admin; the draft's settings
    stay; tree number unchanged.
  - `test_build_refused_when_someone_else_added_a_block`: main adds a block to co's unfinished draft
    during the upload → the build answers 412 naming Main Admin, not today's 409 "already has content".
  - `test_build_after_the_importers_own_change_builds`: co creates the draft, uploads files, changes its
    own settings → the build succeeds.
  - `test_one_person_alone_is_never_refused`: one person, with the base of a window opened before all of
    it, creates a quiz item, adds questions, saves two answers with the same base, reorders, deletes a
    question, renames the item, deletes another item and publishes → no 412.
  - `test_file_uploads_stay_unchecked`: an archive file upload after someone else's change goes through.
  - `test_a_failed_build_leaves_zero_and_the_retry_builds`: a build that fails validation leaves
    `tree_change_no` 0; the next build succeeds.
  - `test_a_build_ignores_the_header`: a build sent with `X-Mathion-Base: 99` after someone else's
    change is still refused.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Add the `base` dependency and the `check_base` call** to each route. In
  `create_option`, the check runs only for a correct answer on a single-choice question. Question and
  option routes reach their item through the parents they already load. The builds call
  `check_base(db, version, 0, user_id, "version", TREE)` right after the draft row is locked and found,
  BEFORE the state, block and prefix refusals (split `lock_empty_draft` into the row lock and its
  refusals).
- [ ] **Step 4: Run** the new file and `test_concurrency_draft_lock.py`. Expected: PASS.
- [ ] **Step 5: Whole backend suite.** Expected: all pass (no existing test sends the header).
- [ ] **Step 6: Commit** `feat(overwrite): checked writes are refused when someone else changed the thing`.

### Task 4: What the browser is told, and the discard rule

**Files:**
- Modify: `backend/mathion/api/content.py` (`get_admin_tree`), `api/versions.py` (`list_versions`),
  `schemas.py` (`ChangeMark`, `VersionResponse`), `api/olx_import.py` (`discard`)
- Test: `backend/tests/test_admin_tree.py`, `backend/tests/test_versions.py`,
  `backend/tests/test_olx_routes.py`

**Interfaces:**
- Consumes: `mark_json`, `names_for`, `TREE` (Task 1).
- Produces:
  - Tree: each item, block and sequence gets `"change": {"no", "by_id", "by", "at"}`; the version gets
    `"change"` (settings) and `"tree_change"`. The version row stays read before the blocks (`:115`
    before `:124`), now required: a comment says so.
  - `class ChangeMark(BaseModel): no: int; by_id: int | None; by: str | None; at: datetime | None`;
    `VersionResponse.tree_change: ChangeMark | None = None`, filled on the admin path of `list_versions`
    only.
  - Discard keeps a draft also when `tree_change_no != 0` (spec R2's third condition). The kept answer
    becomes `{"detail": KEPT, "error_code": "import_kept", "reason": "built" | "changed", "change":
    <tree mark>}`: `built` when its state is not `created` or its label lost the prefix (a build always
    removes it); otherwise `changed` (a block added by hand, or a number above 0). For `changed`, `change`
    names the person `changed_after(version, 0, caller, TREE)` returns; the caller themself when only
    they changed it; nobody (`by_id`, `by`, `at` null) when the number is 0 (a draft from before the
    upgrade with a block added by hand). The windows then say `This draft was changed, so it was kept.`
  - The import status (`olx_import.py` `status`, read by both import windows when a build's answer is
    lost) uses the same facts, so a refused build is not read as built (one rare exception is a recorded
    ruling: someone else removed the prefix during the upload): `built` when its state is not
    `created` or its label lost the prefix; otherwise `{"state": "changed", "change": <tree mark>}` when
    `changed_after(version, 0, caller, TREE)` names someone else; otherwise `built` when it has a block
    (today's reading: the caller's own lost build); otherwise `empty`. The lock-busy `running` answer stays.

- [ ] **Step 1: Write the failing tests:**
  - `test_admin_tree.py`: the field contract at `:100` gains the marks; a tree after main's change and
    co's change names each with `by` and `at`; a deleted writer gives `by_id` and `by` None with `at` set.
  - `test_versions.py`: `tree_change` on the admin list, None on a teacher's list.
  - `test_olx_routes.py`: `test_discard_keeps_a_changed_draft` (a co-admin empties a draft, relabels it
    with the unfinished prefix and discards → 409 `reason: "changed"`, the draft exists);
    `test_discard_keeps_a_draft_its_importer_changed` (`reason: "changed"`, `change.by_id` = the importer);
    `test_discard_still_deletes_an_untouched_draft`; `test_discard_names_the_other_person_first` (main
    changes the draft, then the importer → `change` names Main Admin); a relabelled draft says `reason:
    "built"`, a prefixed draft with a block added by hand says `"changed"`; status: a prefixed draft
    with a block another admin added → `{"state": "changed", "change"}` naming them; the caller's own
    blocks on a prefixed draft → `built`; a relabelled draft → `built`; an untouched one → `empty`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** One `names_for` query per tree.
- [ ] **Step 4: Run** the three files. Expected: PASS.
- [ ] **Step 5: Whole backend suite.** Expected: all pass.
- [ ] **Step 6: Commit** `feat(overwrite): the tree and the versions list carry the numbers; discard keeps a changed draft`.

### Task 5: The editor sends its numbers

**Files:**
- Create: `frontend/src/lib/changeMarks.ts`, `frontend/src/lib/checkedWrites.ts`
- Modify: `frontend/src/lib/types.ts`, `lib/quizAuthoring.ts` and `lib/itemBody.ts` (their checked
  wrappers move out), every caller of a moved wrapper, `pages/editor/VersionEditPage.svelte`,
  `VersionsPage.svelte`, `components/editor/ItemEditorModal.svelte`, the item bodies,
  `VersionSettingsModal.svelte`, `BlockAccordion.svelte`, `SequenceAccordion.svelte`,
  `AccordionHeader.svelte`, the quiz components, `lib/quizContext.ts`
- Test: `frontend/src/tests/changeMarks.test.ts`, `checkedWrites.test.ts`, `checkedWritesScan.test.ts`;
  extend `ItemEditorModal.svelte.test.ts`, `VersionEditPage.svelte.test.ts`; tree fixtures in the 7 test
  files that build one gain `change` (a shared `mark()` helper in `tests/support/`)

**Interfaces:**
- Consumes: the tree and list fields of Task 4; the 412 body of Task 1.
- Produces:
  - `types.ts`: `ChangeMark { no: number; by_id: number | null; by: string | null; at: string | null }`;
    `change: ChangeMark` on `AdminTreeItem`, `AdminTreeBlock`, `AdminTreeSequence`, `AdminTreeVersion`;
    `tree_change: ChangeMark` on `AdminTreeVersion`; `tree_change?: ChangeMark | null` on `Version` (the
    versions page sends `v.tree_change?.no ?? 0` when it is missing: older is harmless, Rule 2).
  - `changeMarks.ts`: `BASE_HEADER`; `withBase(no: number): RequestOpts`; `type ChangeUnit = 'item' |
    'block' | 'sequence' | 'settings' | 'version'`; `interface Changed { unit: ChangeUnit; by: string |
    null; at: string; no: number }`; `changedElsewhere(e: unknown): Changed | null` (an `ApiError` 412 with
    that code); `changedSentence(c: Changed, now: Date): string`; `lastChangeSentence(m: ChangeMark, meId:
    number | null, now: Date): string | null` (null when `at` is null or `by_id === meId`).
  - `checkedWrites.ts`; each signature below gains a required last parameter `base: number`: `saveItem(id, body)` (was
    `patchItem` and `renameItem`), `deleteItem(id)`, `renameBlock(id, title)`, `deleteBlock(id)`,
    `renameSequence(id, title)`, `deleteSequence(id)`, `saveSettings(vid, body)`, `publishVersion(vid)`,
    `deleteVersion(vid)`, `updateQuestion(qid, body)`, `deleteQuestion(qid)`, `createOption(qid, body)`,
    `updateOption(oid, body)`, `deleteOption(oid)`.
  - Rule 2 bindings: `ItemEditorModal` takes `base = untrack(() => item.change.no)` once, at mount, and
    gives it to its bodies, its title saves and the quiz (`QuizCtx.base: number`); `onDeleteItem(base:
    number)` receives the window's number. `VersionSettingsModal` takes `version.change.no` at mount.
    `AccordionHeader` takes the block's or sequence's `change.no` when renaming starts and hands it to
    `onRename(title, base)`. Row actions (delete an item row, a block, a sequence; Publish; Delete
    version, in the bar and on the versions page) read the mark once, when their confirm opens.

- [ ] **Step 1: Write the failing tests:**
  - `changeMarks.test.ts`: `changedSentence` for each unit word (call 2); `Someone` when `by` is null;
    a time 30 s in the future reads "just now"; `lastChangeSentence` → `Lars Holm changed it 1 hour ago.`,
    null for my own change, null for `at` null, `Someone changed it …` for a deleted writer;
    `changedElsewhere` reads only 412 + the code (a 409 → null); a change 400 days old reads "1 year ago".
  - `itemBody.test.ts`: `reportSaveFailure` on a 412 does not reload the tree (the 409 branch never takes it).
  - `checkedWrites.test.ts`: a table of every export with sample arguments; each call's method, path and
    `X-Mathion-Base` header; the module's export names equal the table's keys.
  - `checkedWritesScan.test.ts`: every `.ts` and `.svelte` file under `src/` except `checkedWrites.ts` and
    the tests (`import.meta.glob(..., { query: '?raw', import: 'default', eager: true })`); none may call
    `api.patch` or `api.delete` on `/api/items/`, `/api/blocks/`, `/api/sequences/`, `/api/questions/`,
    `/api/options/` or `/api/versions/${…}`, nor post to `/options` of a question or to
    `/api/versions/${…}/publish`. Must-not-match lines in the test itself: an item reorder, a block create
    and a run publish (`lib/runs.ts`). The editor bar's publish, sent today through
    `` `/api/versions/${savedVid}/${action}` ``, is pinned by Task 9's VersionEditPage test instead.
  - `ItemEditorModal.svelte.test.ts`: `the window keeps the number it opened with when the tree loads
    again` (tree reloads with `change.no` 9 under an open window; its Save sends the old number); `the
    window's trash sends the window's number`; the quiz's checked writes send it too.
  - `VersionEditPage.svelte.test.ts`: Publish sends the `tree_change.no` of the tree on screen when the
    confirm opened.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement** the types, the two modules and the bindings. A 412 at this stage reaches
  today's failure paths as the fallback detail (the questions come in Tasks 7 to 9); `reportSaveFailure`'s
  403/409 branch must not match it.
- [ ] **Step 4: Whole frontend suite, `npm run check`.** Expected: green, 0 errors.
- [ ] **Step 5: Commit** `feat(overwrite): the editor sends the number it showed`.

### Task 6: The question with three answers

**Files:**
- Modify: `frontend/src/lib/askInPlace.svelte.ts`, `components/ui/AskSlot.svelte`,
  `components/ui/InlineConfirm.svelte`, `frontend/scripts/visual-refresh-gate.sh` (only if a rule is added)
- Create: `frontend/src/lib/changedElsewhere.svelte.ts`
- Test: `InlineConfirm.svelte.test.ts`, `askInPlace.svelte.test.ts`, new `changedElsewhere.svelte.test.ts`

**Interfaces:**
- Consumes: `changedElsewhere`, `changedSentence` (Task 5).
- Produces:
  - `Answer` gains `'alt'`; `AskBase` gains `altLabel?: string; altDataAction?: string; altTitle?: string`.
    `InPlaceAsk.answer('alt')` finishes at once, like cancel. `InlineConfirm` renders the alt button first
    when `altLabel` is set (class `ic-btn alt`), with the same 400 ms guard; Cancel still takes focus.
  - `sendChecked<T>(o: { ask: InPlaceAsk; key?: Ask['key']; base: number; kind: 'save' | 'delete' |
    'publish'; own?: Ask; errorTarget?: () => HTMLElement | null /* default () => null */; onAsk?: (q: Ask) => void /* called
    for each question it opens */; send: (base: number) => Promise<T>;
    layout?; align?; label? }): Promise<{ kind:
    'done'; value: T; kept: boolean; asked: Ask | null } | { kind: 'reload' } | { kind: 'cancel' }>`.
    Every question it opens carries `o.key` unchanged (numeric for quiz questions and version rows, as their
    hosts compare `ask.current.key` with the id). `asked` is the last question it opened, still busy after Delete anyway, Publish anyway or Keep mine; the
    site settles it with `settleTo(ask, asked ?? own, target)` exactly as it settles its own question today
    (focus included). When a resend fails (409, 403, 404, offline), `sendChecked` itself settles the
    question it opened, with `settleTo(ask, asked, errorTarget)`, BEFORE it rethrows, so the site's catch
    runs as today and no question is left busy. A 412 asks: save → warning
    `changedSentence`, Reload (alt, data-action `changed-reload`), Keep mine (confirm, danger, data-action
    `keep-mine`); delete → `… Delete anyway?`, `Delete anyway`; publish → `… Publish anyway?`, `Publish
    anyway` (primary). Before asking it settles the ask only when the busy question is its own: `own` (the
    site's confirm, busy while its request ran) or its previous question; a busy question of another row
    is left alone and the newcomer is dismissed, as today. Confirm sends again with `c.no` and loops; a new 412 asks again. `dismissed` counts as cancel. Any
    other error is rethrown.
  - `class ChangeWindow { readonly base: number; constructor(base, load: (hold?: () => boolean) => Promise<boolean>, remount: ()
    => void, quiet: () => boolean); questionOpened(): () => void; reloadNow(): Promise<void>;
    requestRebuild(): void; readonly rebuildPending: boolean; maybeRebuild(): Promise<void> }` and
    `CHANGE_WINDOW_KEY` for context. `load` is a forced tree load (true on `'ok'`); `remount` builds the
    window anew from the tree (`windowGen` up). `reloadNow` (Reload) loads, and after a load that returned
    true remounts without the quiet and question checks: it gives up unsaved text, as its tip says. A failed
    load keeps the window and its text as they are, and the failure is reported as a load failure is today. `requestRebuild` (after Keep mine or Delete anyway) marks a
    rebuild as pending. `maybeRebuild` starts only when one is pending, no question it counted is open and
    `quiet()` holds; it calls `load(hold)` with `hold = () => !quiet() || a counted question is open`
    (the store stores nothing when it returns true; Task 7), so a tree is never stored while the person is
    typing, and then checks both conditions AGAIN before `remount`: if the person
    started typing or a request or question opened while the tree loaded, it does not remount and the
    rebuild stays pending (the next trigger tries again). It is called when a counted question closes,
    from `ItemEditorModal.save()`'s `finally`, when a quiz `track` completes, and when the page's dirty
    registry turns clean (unsaved text discarded). A held load (its own `hold` returned true) keeps the
    rebuild pending; only a failed load clears the mark and keeps the window as it is. One rebuild load runs
    at a time (a `maybeRebuild` call during one does nothing). A `requestRebuild` that arrives while a
    rebuild load runs (a later save's Keep mine) makes that load's `hold` return true, so its older tree is
    neither stored nor used, and `maybeRebuild` starts one more load when it ends, if the conditions hold.

- [ ] **Step 1: Write the failing tests:** the third button's order, label, tip, guard and answer;
  `sendChecked` for done, Keep mine then done (second request carries `c.no`, `kept: true`), Keep mine then a
  second 412 (a new question), Reload, Cancel, Esc, a 409 rethrown; after Delete anyway succeeds and the
  site settles `asked`, the next question in the same ask opens; the same after a 409 and after a 404 on
  Delete anyway or Keep mine (the question is gone, focus on `errorTarget`); a busy question of another row is not
  settled; `maybeRebuild` waits while a question is open or `quiet()` is false, and runs once both clear;
  `a rebuild whose tree arrives after the person started typing does not remount` (the fake `load` calls
  the `hold` it is given after its delay; a field turns dirty meanwhile → `hold` is true, no remount,
  still pending; the field saved → remount); a failed load clears the pending mark; `requestRebuild`
  during a rebuild load: that load stores and remounts nothing, and a second load follows whose tree is
  used;
  Reload remounts even with unsaved text; a Reload whose load fails keeps the window and the text.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** A new CSS rule, if any, goes last in `InlineConfirm`'s style block, alone,
  and is pinned in the gate.
- [ ] **Step 4: Whole frontend suite, `npm run check`, the gate.** Expected: green, ALL PASS.
- [ ] **Step 5: Commit** `feat(overwrite): the in-place question gets a third answer`.

### Task 7: Questions in the item window, the settings dialog and the tree rows

**Files:**
- Modify: `pages/editor/VersionEditPage.svelte` (the window key, `deleteOpenItem`, close after a gone
  save), `components/editor/ItemEditorModal.svelte`, `item/PageBody.svelte`, `item/VideoBody.svelte`,
  `item/AppBody.svelte`, `VersionSettingsModal.svelte`, `BlockAccordion.svelte`, `SequenceAccordion.svelte`,
  `AccordionHeader.svelte`, `lib/quizEdits.svelte.ts` (`InlineEdit`'s contract, for the quiz title),
  `stores/currentEditorVersion.svelte.ts` (`hold`)
- Test: `quizEdits.test.ts`, `currentEditorVersion.test.ts` (`hold`: nothing stored, `'held'`; a forced load
  running when a held load starts still stores its tree; a forced load started during a held load and
  answered first is not overwritten by the held load's older tree), `ItemEditorModal.svelte.test.ts`, `VersionSettingsModal.svelte.test.ts`,
  `BlockAccordion.svelte.test.ts`, `SequenceAccordion.interactive.svelte.test.ts`,
  `VersionEditPage.svelte.test.ts`

**Interfaces:**
- Consumes: `sendChecked`, `ChangeWindow` (Task 6); `checkedWrites` (Task 5).
- Produces: the page's item window key becomes `` `${it.id}:${windowGen}` ``; `windowGen` goes up after a
  forced tree load for a Reload or a Keep mine. `ItemEditorModal` creates the `ChangeWindow` and sets it in
  context; `quiet()` = no save running, no quiz request on its way, nothing unsaved in the page's dirty
  registry. The page hands the window `onLoadTree: (hold?: () => boolean) => Promise<boolean>` (a forced
  tree load, true on `'ok'`; `loadAdminTree(vid, { force: true, hold })` gains `hold`: called after the
  fetch and before the tree is stored, and when it returns true nothing is stored and the load answers
  `'held'`, read as false (every load takes a start number; the store remembers the start number of
  the tree it holds and never stores an older-started tree over it. A load without `hold` keeps today's
  token rule too. A load with `hold` takes no token, so a load already running is never discarded by one
  that stores nothing, and it stores only when no load that started after it has stored), so a tree in which someone else deleted the item cannot unmount a window with
  unsaved text; `maybeRebuild` passes `hold = () => !quiet() || a counted question is open`, Reload passes
  none; `'discarded'` means a newer load overtook it, so it waits for that load and uses its result) and
  `onRemount: () => void` (`windowGen` up); they become the `ChangeWindow`'s `load` and `remount`.
  `ItemEditorModal.save()` skips its own forced tree load while `rebuildPending` (the rebuild loads it).
- `deleteOpenItem` lets a `changedElsewhere` error reach the window (it swallows every error today); the
  window's trash runs `sendChecked` around `onDeleteItem(base)` in its `bodyAsk`.

Behaviour (spec P4):
- Save in the window (page, video, title, app link): the question in the window's own ask. Reload →
  `reloadNow`. Keep mine → after it goes through, `requestRebuild`; the rebuild runs when the save's
  `finally` finds the window quiet. Cancel → the text stays. Order: `requestRebuild()` is called BEFORE
  the site settles `asked` (the app link and the app removal run outside `save()`, so that close is their
  only trigger), and `save()`'s `finally` calls `maybeRebuild` AFTER `saving = false`.
- The app file: a link refused as changed elsewhere removes the upload as a failed link does today;
  Keep mine repeats both steps.
- The window's trash and the item, block and sequence row deletes: `Delete anyway?`. Cancel on any of
  them reloads the tree (the window keeps its number).
- Block and sequence rename: the question under the row, in the tree's ask.
- Settings dialog: the question in its footer ask. Its Reload is a remount: the page's
  `{#if settingsOpen}` block gains a `{#key settingsGen}`, raised only after a forced tree load that returned `'ok'` (a failed load keeps the dialog and its
  typed fields), so the dialog
  takes fields and number together from the new tree (Rule 2).
- A save into something deleted meanwhile (404): today's message, the window stays open, the tree loads
  when the window is closed. A row action that gets a 404 reloads the tree at once.
- A 403 or 409 on a resend: today's handling, the question is gone.

`InlineEdit`'s contract (`lib/quizEdits.svelte.ts:149`, `commit` at `:245`), built here because the
quiz title (`ItemEditorModal.svelte:130`) is an `InlineEdit`, and used by Task 8: today `commit` treats every
resolved `send()` as saved, announces "Saved" and closes or resets the field. `send` may now resolve to
`NOT_SAVED` (a symbol exported from `quizEdits.svelte.ts`); `commit` then keeps the field open with the
person's text, announces nothing and reports no failure. A site whose `sendChecked` returns `cancel` or
`reload` resolves `NOT_SAVED` (on `reload` the window is rebuilt anyway). `send` also receives the field's
confirmed question, still busy: `send(value, confirmed: Ask | null, opened)`; a site passes it to `sendChecked` as
`own`, so a 412 after a confirm question replaces that question in the field's own ask instead of being
dismissed as another's. After Cancel (and Esc) on such a question, focus returns to the field, as
`InlineEdit.ask` does for its own questions. `send`'s third argument `opened: (q: Ask) => void` is
passed to `sendChecked` as `onAsk`, so the edit knows the questions opened for it. An edit unmounted while
one of its own questions waits (`#asked`, or the last one reported through `opened`) dismisses it; a question
of another control in the same ask (the trash's #19 or the navigation question in `bodyAsk`) is left alone,
as today (`quizEdits.test.ts:437`, "never another site's on a shared row", stays unchanged). Dismissed
counts as cancel, so `sendChecked` returns and the `track` ends.

- [ ] **Step 1: Write the failing tests:** `VersionEditPage.svelte.test.ts`: a rebuild load whose tree no
  longer has the open item, while a field is dirty: the tree is not stored, the window and its text stay;
  per site, a 412 shows the question with its words and buttons;
  `quizEdits.test.ts`: a `send` resolving `NOT_SAVED` keeps the field open with its text, announces nothing
  and reports no failure; `send` receives the confirmed question (null without one); the quiz title: Cancel
  on a refused title save keeps the typed title and focus is back in the field; an edit unmounted while a
  `sendChecked` question waits in its ask resolves it as cancel and its `track` ends; the title unmounted
  while the trash's delete question is open in `bodyAsk` leaves that question open;
  Keep mine sends `no` and then rebuilds the window (a new mount: a fresh `GET` of the questions for a
  quiz); `after Keep mine in a page body, the next save sends the new number` (no second question); Reload rebuilds and drops typed text; Cancel keeps it; the app link's Keep mine uploads again;
  a 404 save keeps the window and reloads on close; a row 404 reloads at once; a 409 on Keep mine shows
  today's message; Cancel on a row delete reloads the tree; `Keep mine while a text is unsaved: discarding
  that text rebuilds the window, and the next write sends the new number` (the dirty registry's trigger).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Whole frontend suite, `npm run check`, the gate.** Expected: green, ALL PASS.
- [ ] **Step 5: Commit** `feat(overwrite): questions in the item window, the settings and the tree`.

### Task 8: Questions in the quiz editor

**Files:**
- Modify: `components/editor/quiz/QuizBody.svelte`, `ChoiceAnswers.svelte`, `KeyAnswer.svelte`,
  `QuestionTextModal.svelte`, `ExplanationModal.svelte`, `lib/quizContext.ts`
- Test: `ChoiceAnswers.svelte.test.ts`, `KeyAnswer.svelte.test.ts`, `QuizModals.svelte.test.ts`,
  `QuizBody.svelte.test.ts`; `support/quizHarness.svelte.ts` gains `failNext(..., 412, body)` use and a
  `ChangeWindow` in its context

**Interfaces:**
- Consumes: `ChangeWindow` from context and `InlineEdit`'s `NOT_SAVED` / `send(value, confirmed, opened)` (Task 7),
  `sendChecked` (Task 6), `QuizCtx.base` (Task 5).

The ten places (spec "Work on the editor"): marking an answer, an answer's text, adding an answer
(`createOption` always carries the base; the server checks only the single-choice correct case), deleting an
answer, the key answer (numeric and text), the question text, the explanation and its removal, deleting a
question. The quiz's name is Task 7's title save. Each keeps its own question in the ask it uses today
(`markAsk`, `cardAsk`, the modal's own ask); deleting an answer, which has no confirm today, asks in
`markAsk` only when refused. After Keep mine or Delete anyway: `requestRebuild`, run by `maybeRebuild`
when the `track` ends. Cancel on a refused delete reloads the tree, as in Task 7.

Every `InlineEdit` site here uses Task 7's contract: answer texts, the first answer's creation (the input
keeps its text) and both key edits resolve `NOT_SAVED` on `cancel` or `reload`, and the key edits pass their
confirmed key question (published versions) to `sendChecked` as `own`. (The quiet tree reload
when a window closes after a quiz write is Task 9's.)

- [ ] **Step 1: Write the failing tests:** Cancel on a refused answer-text save
  keeps the typed text; Cancel on a refused first-answer creation keeps the input's text; a quiz question
  delete refused shows its replacement question in the card (numeric key) and answers it;
  in a published version, the key question confirmed, the key save refused with 412: the "changed
  elsewhere" question appears in the field, and Keep mine resends with `c.no`; Cancel on a refused key
  save (numeric and text) keeps the typed key; a draft question deleted from the card while a 412
  question waits in its answer-text field: the field's question resolves, the window's trash is usable
  again and the pending rebuild runs;
  each place answers a 412 with its question and Keep mine
  resends with `no`; two answers marked in two questions at once, both refused, keep two questions, and the
  window is rebuilt only after both are answered; a text kept by Cancel blocks the rebuild after the other
  question's Keep mine; Reload mounts the cards anew (each card's options fetched again); every quiz
  write in one window sends the same number, the window's, however many edits come before it (the server
  side of "a person alone" is Task 3's test). The harness's `failNext` gains an optional body so a test can
  answer 412 with the full `changed_elsewhere` body.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Whole frontend suite, `npm run check`.** Expected: green.
- [ ] **Step 5: Commit** `feat(overwrite): questions in the quiz editor`.

### Task 9: Publish, delete version, and the confirm sentence

**Files:**
- Modify: `pages/editor/VersionEditPage.svelte` (`transitionText`, `transition`, `deleteVersion`, the
  window close), `pages/editor/VersionsPage.svelte` (`deleteVersion`), `SequenceAccordion.svelte` (row
  delete warning), `ItemEditorModal.svelte` (reports a quiz write; no sentence: the window shows the
  content), `stores/currentEditorVersion.svelte.ts` (`quiet` option)
- Test: `VersionEditPage.svelte.test.ts`, `VersionsPage.slots.svelte.test.ts`,
  `SequenceAccordion.interactive.svelte.test.ts`, `currentEditorVersion.test.ts`

**Interfaces:**
- Consumes: `lastChangeSentence` (Task 5), `sendChecked` (Task 6), `session.user.id`.
- Produces: `loadAdminTree(vid, { force: true, quiet: true })`: sets neither `loading` nor `error`; on
  failure the old tree stays and it returns `'error'` (Task 11 reuses it). `quiet` combines with Task 7's
  `hold`. The page gains `quietHold(): boolean`: true while an item window or the settings dialog is
  open, an in-place question is open, a rename field is open, or a field is unsaved (the dirty registry,
  an open add-block field included). Every quiet load passes `hold: quietHold`, so a tree that arrives
  after the person opened something cannot unmount it (Task 11 reuses it).
- Closing an item window after a quiz write in it reloads the tree quietly, so the confirm sentence of a
  row or of Publish does not name the previous writer after my own quiz edits (P4). "Closing" is the
  route leaving the item (the page's expanded item goes from an id to none), not the window's unmount:
  a Reload or Keep mine rebuild unmounts it too and loads the tree already. The window tells the page it
  saw a quiz write through a prop callback. The reload runs only while the route is still on the version
  whose window closed (`stillOnVid(savedVid)`, as every editor reload does); leaving the version clears the
  "saw a quiz write" mark and reloads nothing. The mark is cleared only when the reload answers `'ok'`;
  a held or failed close reload keeps it, so the next close reloads again.

- [ ] **Step 1: Write the failing tests:**
  - The confirms of an item row delete, Publish and Delete version (bar and versions page) end with
    `Lars Holm changed it 1 hour ago.` when the mark's writer is someone else, including an item just
    created by someone else, and a version created (or copied) by someone else that nobody changed; not
    when it is me; not when `at` is null.
  - Publish refused → `Lars Holm changed this version 2 minutes ago. Publish anyway?`; Publish anyway sends
    `no`; Cancel reloads the tree. Delete version likewise with `Delete anyway`, and on the versions page
    Cancel reloads the list.
  - A 409 or 403 on Publish anyway: today's handling (including `refusedAsNotMain`).
  - `a person alone never gets a question` (P6, browser side): a window opened, edited (answers accepted),
    closed, opened again, edited, closed; then a row delete and Publish send the numbers of the tree on
    screen and no question or sentence about another person appears.
  - Closing a window after a quiz write reloads the tree quietly, and the row's confirm then shows no
    sentence about the previous writer; closing without a write reloads nothing; after a quiz write,
    navigating straight to another version makes no reload of the old version and the new version's tree
    is the one shown; a rebuild reloads once,
    not twice; `quiet` keeps `loading` and `error` untouched and the old tree on failure
    (`currentEditorVersion.test.ts`).
  - A close reload answered late: before it answers, the person opens another item and types in it, and
    the response's tree no longer has that item (deleted elsewhere). Nothing is stored, the window and its
    text stay, and the next close reloads again.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Only `publish` goes through `publishVersion`; archive, revert, disable and
  enable keep their unchecked post.
- [ ] **Step 4: Whole frontend suite, `npm run check`.** Expected: green.
- [ ] **Step 5: Commit** `feat(overwrite): publish and delete ask when someone else changed the version`.

### Task 10: The import windows

**Files:**
- Modify: `lib/archive/importRun.ts`, `lib/olx/run.ts`, `components/editor/ArchiveImportModal.svelte`,
  `components/editor/OlxImportModal.svelte` (path as in the repo)
- Test: `archiveImportRun.test.ts`, `olxRun.test.ts`, `ArchiveImportModal.svelte.test.ts`,
  `OlxImportModal.svelte.test.ts`

**Interfaces:**
- Consumes: the 412 body (Task 3), the discard answer's `reason` and `change` and the status
  `changed` answer (Task 4),
  `changedElsewhere`, `lastActiveText`.
- Produces: `buildArchiveImport` and `runBuild` return `{ kind: 'changed', changed: Changed }` on a 412,
  and `buildStatus` (both imports use it after a lost build answer) returns the same `changed` kind for a
  status `changed` (Task 4), never `committed-unknown`;
  `discardDraft` returns `'deleted' | 'built' | 'failed' | { kept: 'changed'; change: ChangeMark }` (the
  409 reading at `run.ts:210`; `'failed'` stays). Four places read it: each modal's `deleteDraft` and its
  "Unfinished imports" list (`deleteListed`, ArchiveImportModal `:236-248`, OlxImportModal `:256-267`),
  which today treats anything but `'built'` as "was deleted".

- [ ] **Step 1: Write the failing tests:** a refused build shows call 5's first sentence, offers no Delete
  draft, and never says the draft was built (archive and Open edX); the same when the build's answer is
  lost (status 0 or 502) and the status says `changed` (archive and Open edX); a discard kept as `changed` by someone
  else shows the second sentence, by me the third; `built` keeps today's sentence. In both lists, a row
  kept as `changed` stays listed with `Lars Holm changed “X” 5 minutes ago, so it was kept.` (or `You
  changed “X”, so it was kept.`, or, when the answer names nobody, `“X” was changed, so it was kept.`),
  never "was deleted"; `'failed'` keeps today's sentence. `deleteDraft` with nobody named shows `This draft
  was changed, so it was kept.`
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Whole frontend suite, `npm run check`.** Expected: green.
- [ ] **Step 5: Commit** `feat(overwrite): the import windows say when a draft was changed and kept`.

### Task 11: Coming back to the tab

**Files:**
- Modify: `lib/api.ts` (the running-requests counter), `stores/currentEditorVersion.svelte.ts`
  (nothing new: Task 9 built the `quiet` option), `pages/editor/VersionEditPage.svelte`
- Test: `api.test.ts`, `currentEditorVersion.test.ts`, `VersionEditPage.svelte.test.ts`

**Interfaces:**
- Consumes: `loadAdminTree(vid, { force: true, quiet: true, hold })` and the page's `quietHold()` (Task 9).
- Produces: `requestsRunning(): number` in `api.ts` (up when a request starts, down in `finally`).
- The checks run twice: before the fetch (`!quietHold() && requestsRunning() === 0`) and again when the
  tree arrives, as its `hold` (`quietHold() || requestsRunning() > 0`; the reload's own request has ended
  by then). Only a reload that answered `'ok'` starts the 10 s pause.

- [ ] **Step 1: Write the failing tests:** `visibilitychange` to visible reloads the tree quietly when
  nothing is open; not with an item window, the settings dialog, any in-place question, a rename field,
  an unsaved field (an open add-block field included), or a request running; not twice within 10 s (fake timers); a failed quiet reload shows
  no banner and keeps the tree; hidden → nothing; a reload answered late, after the person opened an item
  and typed in it, whose tree no longer has that item: nothing is stored, the window and its text stay,
  and a later return reloads.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** with `<svelte:document onvisibilitychange>` in the page, call 6's checks.
- [ ] **Step 4: Whole frontend suite, `npm run check`.** Expected: green.
- [ ] **Step 5: Commit** `feat(overwrite): the editor reloads quietly when its tab is returned to`.

### Task 12: The browser pass and the docs

**Files:**
- Modify: `docs/superpowers/specs/2026-12-03-co-admins-design.md` (the plan's calls, marked *(plan,
  2026-12-04)*), `PROJECT.md` (one sentence on overwrite protection where co-admins are described)

- [ ] **Step 1: Whole backend suite, whole frontend suite, `npm run check`, the gate.** Expected: green,
  ALL PASS.
- [ ] **Step 2: Browser pass in agent-browser**, dev servers on 127.0.0.1, the dev DB migrated, a main
  admin and a co-admin signed in on one draft, the write guard checked before every write click. One check
  at a time:
  1. Both open the same page item; main saves; co saves → the question names main; Keep mine; the
     window shows co's text and later saves ask nothing.
  2. The same with Reload: main's text appears, co's typed text is gone.
  3. A quiz: main changes an answer; co marks another answer correct → the question in the card.
  4. Main renames a block; co renames it → the question under the row.
  5. Main edits an item; co deletes its row → the confirm ends with main's sentence; the delete goes
     through only after Delete anyway when main changed it after co's tree loaded.
  6. Publish by co after main's change → `Publish anyway?`; Cancel reloads the tree.
  7. One person alone, two tabs, saves in both: no question ever.
  8. Co switches tabs and back with nothing open → the tree shows main's latest change; with a window
     open → nothing reloads.
  9. Archive import: main changes the draft's settings while co's files upload → co's window says the
     import stopped and the draft was kept.
  10. Reload with the backend stopped just before the click: the window keeps co's typed text, and the
      load failure is visible with the window open (if the page's banner sits hidden under the window,
      that is a finding).
  Only what is Safari-specific goes to the owner (the three-button question by keyboard, the Reload tip).
- [ ] **Step 3: Write the two docs.**
- [ ] **Step 4: Commit** `docs(overwrite): the design's calls and PROJECT.md`.
