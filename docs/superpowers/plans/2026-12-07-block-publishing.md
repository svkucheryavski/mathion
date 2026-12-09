# Publishing by block — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An admin publishes a version's blocks one at a time, in order. Each published block appears at once
in every run of the version and is frozen from then on, and students see nothing of the blocks not yet
published.

**Architecture:**
- Each block gets a nullable `published_at`, a subtree change number (`tree_*` columns, as the version has),
  and a fixed stored `order` once published. A deferred unique key on `(version_id, order)` backs this.
- One helper module, `api/block_state.py`, decides what a write may do inside a block. Every authoring route
  asks it instead of reading `version.state`.
- Two new routes publish and unpublish a block. They replace the whole-version Publish and Revert routes,
  which are removed.
- Student, teacher and file routes filter on `published_at`. A shared advisory lock on the block keeps
  Unpublish from racing a student's first visit or a new mini-project.
- On the client, the editor gets per-block rights and a publish strip on each block. The versions page, the
  New run dialog and the run pages read block counts that the server sends.

**Tech Stack:** FastAPI, SQLAlchemy, PostgreSQL and Alembic (pytest); Svelte 5 runes and TypeScript (vitest
with jsdom); `frontend/scripts/visual-refresh-gate.sh`.

**Spec:** `docs/superpowers/specs/2026-12-07-block-publishing-design.md` (rev 3, approved 2026-12-07). Its
sections B1–B9 decide every case this plan does not name. Section references below (B3, B5 …) point there.

## Global Constraints

- **Branch and timing.**
  - Branch `feat/block-publishing`, local. No push.
  - Building starts before Codex (owner, 2026-12-07). On or after 2026-12-10 Codex reads the spec, this
    plan and all code built so far together. Its findings go in as fixes on the branch.
  - Nothing is merged and the dev database is not upgraded before that Codex pass.
- **Dependencies and conventions.**
  - No new dependencies, backend or frontend. Svelte 5 runes only. PostgreSQL only.
  - Component tests use `mount` / `unmount` / `flushSync` from `svelte`, and `settle()` from
    `./support/settle`.
  - Code comments are one short plain line.
- **CSS and the gate.**
  - App CSS in px.
  - Every CSS rule this plan adds is pinned in `frontend/scripts/visual-refresh-gate.sh` in the same task, and
    `EXPECTED_CHECKS` is bumped (3251 today).
  - A new rule goes at the END of its style block and never shares a selector list with a pinned rule.
- **Locks.**
  - Advisory locks are taken in ascending namespace order (`api/advisory.py`).
  - The new block namespace is `LOCK_NS_BLOCK = 5`, keyed by block id.
  - Student writes take only its **shared** form, never `lock_draft`.
- **Overwrite protection.**
  - The request header `X-Mathion-Base` carries the block's subtree number on a block publish.
  - A version's first block also sends `X-Mathion-Settings-Base`, the settings number.
  - Unit words: `block` gives "this block"; `settings` gives "the version settings".
  - Publish and unpublish raise no number.
- **Exact strings (spec B2, B3, B6, B7).**
  - Publish confirm: `Publish block 3 "Eigenvalues"? Students in every run of this version see it at once. After that it can only be corrected, not restructured.`
    On a version's first block, followed by ` This version can then be chosen for new runs.` Then the
    last-other-writer sentence, last, as today (`withLastChange`).
  - Unpublish confirm: `Unpublish block 3 "Eigenvalues"? Students no longer see it, and it can be changed freely again.`
  - Archive confirm, added when blocks are unpublished:
    - one block: `Block 4 is not published and never will be in this version.`
    - several: `Blocks 4 and 5 are not published and never will be in this version.` or
      `Blocks 4, 5 and 6 are …`
    - then ` 2 runs use it.` or ` 1 run uses it.`, or nothing for none.
  - Buttons: `Publish block 3`, `Unpublish`. Block state text: `Published 03 Dec 2026` (the app's
    `formatShortDate`) or `Draft`.
  - Versions page states: `Draft`, `2 of 4 blocks published`, `Published`, `Archived`. A version with no
    blocks that is published reads `Published`.
  - Preview mark: `Not published yet`. Main-admin tip: `Only the main admin can do this` (`MAIN_ADMIN_ONLY`).
- **Exact 409 details (my wording; spec B2, B3).**
  - Out of order: `Publish block 2 "Matrices" first.`
  - Already published (also the loser of two publishes at once): `This block is already published.`
  - Unpublish of an unpublished block: `This block is not published.`
  - Not the last: `Only the last published block can be unpublished.`
  - Student work: `3 students have opened this block, so it stays published.` (`1 student has`)
  - Mini-project: `A run has a mini-project for this block, so it stays published.`
  - Only block: `Runs or students use this version, so its only published block stays published.`
  - Structure inside a published block: `This block is published: it can only be corrected, not restructured.`
  - Delete a version that runs use: `Runs use this version, so it cannot be deleted.`
  - Nothing published (add students, publish run): `No block of this run's version is published yet.`
- **Running tests.**
  - Backend: `cd backend && .venv/bin/python -m pytest -q -x -p no:cacheprovider <files>`. Whole suite
    without `-x`. Never two test runs at once. Always the `.venv` interpreter. Redirect long output into
    `.superpowers/sdd/2026-12-07-block-publishing/`.
  - Frontend: `cd frontend && npm test` (the WHOLE suite in each frontend task) and `npm run check`
    (0 errors). Green means exit 0 and no `Errors` / `Unhandled` line.
- **Review and commit, each task.**
  - Tests first.
  - Then the owner's review loop on the uncommitted diff: Opus and Fable until both are clean on the same
    state. Then the commit. Then the owner's OK before the next task. Codex comes in the joint pass above.
  - Commits end with the session's `Co-Authored-By` trailer.
- **Dev database and servers.**
  - The dev database is upgraded only with the owner's yes (Task 14).
  - Dev servers on 127.0.0.1 only. Work stays inside the repository directory.

## Calls made in this plan (for the owner to check)

1. **Routes.** `POST /api/blocks/{id}/publish` and `POST /api/blocks/{id}/unpublish`. Both return the version,
   as today's Publish did.
   - The whole-version `POST /api/versions/{id}/publish` and `/revert` are removed.
   - So are `POST /api/courses/{id}/enroll` and `/enroll-batch`.
   - The tests that used them move to small helpers (Tasks 3, 4 and 7).
2. **Second number:** a second header, `X-Mathion-Settings-Base`, sent only on a version's first block.
3. **Reorder:** the request lists the unpublished blocks in their new sequence. The server stores
   `last published order + 1, + 2, …`, also in a draft. The order values sent only give the sequence.
4. **Run versions:** a new `GET /api/courses/{id}/run-versions`, for the main admin only, returns the
   versions a run may use.
   `POST /api/courses/{id}/runs` takes a required `version_id`.
5. **Run lock:** run creation, adding students and Unpublish all take the course enrolment lock
   (`LOCK_NS_ENROLLMENT`, namespace 0), which adding students already takes.
6. **Own-address links:** a link or image whose address path is `/assets/<this version id>/<name>` counts as
   a reference to `<name>`, from any host. This applies to items, questions, the version info and block info.
7. **Reference rebuild:** one function rebuilds a version's references. Every upload calls it under the draft
   lock, and a second migration runs it for every version.
   - The migration uses plain SQL and imports `mathion.markdown` (`extract_asset_filenames` and
     `own_asset_names`). No earlier migration imports `mathion`. The trade-off: copying the parser into the
     migration would freeze it, but it is large. `markdown.py` loads only libraries and `latex_mathml`. If a
     later change renames either function, fresh installs break, and the migration test guards that.
8. **Badge wording:** the versions page shows `Draft` where it shows `created` today (spec B7).
9. **Run count:** the admin tree sends `run_count` to the main admin only (null for others). Only the main
   admin's Archive confirm needs it, and a co-admin is not shown run facts (co-admins design).
10. **Ties at the upgrade keep the sequence students see and reuse no number:** in a version with a tie, the
   first tied block keeps its order. Every block after it by `(order, id)` takes the version's highest order
   plus one, plus two, and so on. So [1, 2, 2, 3] becomes [1, 2, 4, 5]. A reused number would let a new
   submission file overwrite an old one. Ties exist only in old data: `create_block` numbers under the lock.
11. **Date:** the block's publish date uses the app's short date (`Published 03 Dec 2026`), not the sketch's
   `3 Dec`.

## Review Focus

These five cases are not covered by any task's tests as the spec lists them. Each line names the test now
added to the owning task.

1. **A stale editor.** A co-admin's editor still shows block 3 as next, but the main admin has unpublished
   block 2 meanwhile. Publish block 3 must be refused with `Publish block 2 "…" first.`, and the editor
   reloads its tree. *(Task 3 server test; Task 11 client test.)*
2. **A version published with no blocks before the upgrade.** It stays `published`, shows `Published` on the
   versions page, never appears in the New run dialog, and gets no publish strip.
   *(Task 1 migration test; Task 7 run-versions test; Task 12 badge test.)*
3. **An archived version with unpublished blocks.** Students get only the published blocks. The editor shows
   the others as `Draft` with no Publish button, and every write into them is refused.
   *(Task 2 freeze test; Task 6 content test; Task 11 client test.)*
4. **A student page open across a publish.** Tracking an existing item keeps working, and the new block shows
   after the next course load. Nothing errors. *(Task 6 test: track before and after a publish.)*
5. **An upgraded version with gaps (orders 1 and 3).** The editor numbers blocks 1 and 2 by position, the next
   publish stores order 4, and the mini-project title says `Block 4`. The editor keeps numbering by position,
   as today. *(Task 3 test; Task 7 mini-project title test.)*

---

### Task 1: The data and the upgrade

**Files:**
- Create: `backend/alembic/versions/c4e8b2f6a1d9_block_publishing.py` (down_revision `2e764e6e0c2d`)
- Modify: `backend/mathion/models.py` (`Block`, `AssetReference`)
- Test: `backend/tests/test_migration_block_publishing.py` (pattern: `tests/test_migration_one_admin_last_seen.py`)

**Interfaces:**
- Produces:
  - On `Block`:
    - `published_at: datetime | None`;
    - `tree_change_no`, `tree_changed_by_id`, `tree_changed_at`, `tree_other_change_no`,
      `tree_other_changed_by_id` and `tree_other_changed_at`, exactly as on `CourseVersion`, so
      `change_marks.TREE` works on blocks;
    - `UniqueConstraint("version_id", "order", name="uq_block_version_order", deferrable=True, initially="DEFERRED")`.
  - On `AssetReference`: `block_id: int | None`, a foreign key to `blocks.id` with `ondelete="CASCADE"`,
    indexed.

- [ ] **Step 1: Write the failing migration tests.** Each one seeds rows at `BEFORE = '2e764e6e0c2d'` with
  plain SQL, upgrades to head, and asserts:
  - `test_published_and_archived_versions_get_block_times`: every block of a published or an archived
    version has `published_at` equal to the version's `published_at`. Orders are unchanged, for example
    [1, 3] stays [1, 3].
  - `test_drafts_get_none`: no block of a draft has a publish time.
  - `test_state_unchanged`: a published version with no blocks is still `published`.
  - `test_order_ties_moved`: orders [1, 2, 2, 3] (ids ascending) become [1, 2, 4, 5]. The sequence by
    `(order, id)` is unchanged, and no number another block had is reused. A version without ties is
    untouched.
  - `test_unique_order_deferred`: swapping two blocks' orders inside one transaction commits, and two equal
    orders at commit raise `IntegrityError`.
  - `test_tree_columns_start_at_zero`: every existing block has `tree_change_no == 0`.
  - `test_downgrade_drops_columns`: a downgrade then an upgrade round-trips.

- [ ] **Step 2: Run them.** Expected: FAIL (no revision `c4e8b2f6a1d9`).

- [ ] **Step 3: Write the migration and the model columns.** The upgrade does these steps in this order:
  1. add the columns;
  2. fix order ties as in call 10, and log each fixed version id with `print` (shown in the `mathion update`
     output);
  3. create the deferred unique key;
  4. set `published_at` from the version for every block of a `published` or `archived` version.

  The downgrade drops all of them.

- [ ] **Step 4: Run the migration tests, then the whole backend suite.** Expected: PASS. The suite is green
  apart from tests that create two blocks with the same order. Fix each of those to use distinct orders, and
  list them in the ledger.

- [ ] **Step 5: Commit** — `feat(block-publishing): block publish times, subtree numbers and unique orders`

### Task 2: What a write may do inside a block

**Files:**
- Create: `backend/mathion/api/block_state.py`
- Modify:
  - `backend/mathion/api/change_marks.py` (`raise_numbers`)
  - `backend/mathion/api/blocks.py`, `items.py` and `questions.py`: every route that reads `version.state`
    today
  - `backend/mathion/api/blocks.py` (`create_block`), `version_clone.py`, `archive/importing.py` and
    `olx/apply.py`: new blocks get `record_creation(block, uid, now, TREE)`
  - `backend/tests/publishing.py` (created here): `mark_published(db, version)`
  - the test files that set `state="published"` or `"archived"` on a version directly (21 places in 12
    files, for example `test_student.py`, `test_student_mini_projects.py`,
    `test_dashboard_item_drilldown.py`): each also calls `mark_published`
  - `tests/test_reorder.py:20-29` (published reorder now 400) and `tests/test_bounded_type_inputs.py:251-259`
    (a reorder no longer stores the value sent)
  - `tests/test_concurrency_draft_lock.py:218`: the SQL that sets the version to `published` while a delete
    waits also stamps the block's `published_at`
- Test: `backend/tests/test_block_freeze.py`; `backend/tests/test_change_numbers.py` (add cases)

**Interfaces:**
- Produces, in `api/block_state.py`:
  - `BlockMode = Literal["created", "published", "archived"]`
  - `block_mode(version: CourseVersion, block: Block) -> BlockMode`
    - `archived` if the version is archived;
    - else `published` if `block.published_at` is set;
    - else `created`.
    - A disabled version is refused earlier, as today.
  - `block_of_sequence(db, sequence_id) -> Block`, `block_of_item(db, item: Item) -> Block`
  - `last_published_order(db, version_id) -> int` (0 when none)
  - `FROZEN = "This block is published: it can only be corrected, not restructured."`
- Produces, in `tests/publishing.py`: `mark_published(db, version) -> None`. It stamps every block of the
  version with the version's `published_at` (or now) and commits. It is for fixtures that set `state`
  directly.
- Produces, in `change_marks.py`:
  - `raise_numbers(version, unit_row, user_id, now, block: Block | None = None) -> None`
  - Order of writes: the unit row, then `block` with the `TREE` prefix, then the version tree, last.
    `block` may be the unit row itself; a block rename raises both of its numbers.

- [ ] **Step 1: Write the failing tests.**
  - `test_block_freeze.py`: one version with block 1 published (set `published_at` directly in the test) and
    block 2 unpublished. Parametrised over every structure route: create, delete and reorder for sequences,
    items, questions and options.
    - Inside block 1 each answers 409 with `FROZEN`.
    - Inside block 2 each succeeds.
    - With the version archived, each answers 409 inside block 2 too.
    - The PATCH allow-lists (`_BLOCK_EDITABLE_PUBLISHED`, `_SEQUENCE_EDITABLE_PUBLISHED`,
      `_ITEM_EDITABLE_PUBLISHED`, `_QUESTION_EDITABLE_PUBLISHED` and `_OPTION_EDITABLE_PUBLISHED`) apply in
      block 1 and not in block 2.
  - `test_block_level_routes`, in a version with block 1 published:
    - `POST /api/versions/{id}/blocks` succeeds, and the new block's order is above every other order.
    - `DELETE` block 1 answers 409. `DELETE` an empty unpublished block succeeds.
  - `test_reorder_unpublished_only`:
    - A reorder that names block 1 answers 400 `Reorder list must name every unpublished block, and only those`.
    - Naming blocks 3 and 2 stores their orders as 2 and 3 (last published order 1, + 1, + 2).
    - Block 1's stored order is unchanged.
  - `test_change_numbers.py`, new case `test_every_write_inside_a_block_raises_its_subtree_number`:
    - Parametrised over every authoring write inside a block: block PATCH, every sequence, item, question
      and option write, and an app upload through the item route.
    - Each one raises `block.tree_change_no` by 1.
    - A write in another block leaves it alone.
    - Version-level writes (settings, block create or reorder) leave every block's subtree number alone.
  - `test_copy_starts_unpublished`: a copy of a partly published version (duplicate route) has no block with
    a publish time, and the copy is `created`. It passes already after Task 1 and stays as a guard.

- [ ] **Step 2: Run them.** Expected: FAIL (today the routes read `version.state`), apart from the guard
  `test_copy_starts_unpublished`.

- [ ] **Step 3: Implement `block_state.py` and switch every guard to `block_mode`.**
  - Where a route has the block, pass it to `raise_numbers(..., block=block)`.
  - `create_block` allows `created` and `published` versions. `reorder_blocks` follows call 3.

- [ ] **Step 4: Switch the direct-state fixtures to `mark_published`, and update the two reorder tests.**
  List each file in the ledger.

- [ ] **Step 5: Run the two files, then the whole backend suite.** Expected: PASS.

- [ ] **Step 6: Commit** — `feat(block-publishing): per-block freeze and subtree numbers`

### Task 3: Publishing a block

**Files:**
- Modify:
  - `backend/tests/publishing.py` (from Task 2): add `publish_all`
  - `backend/mathion/api/versions.py`: remove `publish_version`; add `publish_block`. The block checks and
    the rendering move into `_check_block(db, block)` and `_render_block(db, version, block)`.
  - `backend/mathion/api/change_marks.py`: `read_settings_base`
  - `backend/tests/conftest.py` (`seed_publishable_version`) and every test that posts
    `/api/versions/{id}/publish` (about 77–96 calls in 43–45 files; the ledger records the real count)
  - `backend/tests/test_concurrency_draft_lock.py:15,170`: the direct `publish_version` import and call
    become a `publish_block` race (an edit in the block against its publish)
  - `backend/tests/test_change_numbers.py:245-276`: the route table of writes that raise nothing loses
    the old publish and gains `POST /api/blocks/{id}/publish`
- Test: `backend/tests/test_block_publish.py`

**Interfaces:**
- Consumes: from Task 2, `block_mode`, `last_published_order`, `raise_numbers`.
- Produces:
  - `POST /api/blocks/{block_id}/publish` returns `VersionResponse`.
    - Who: any course admin.
    - Headers: `X-Mathion-Base` (the block's subtree number) and, on the first block,
      `X-Mathion-Settings-Base`.
  - `read_settings_base(request) -> int | None`, the same rules as `read_base`, for the header
    `X-Mathion-Settings-Base`.
  - `tests/publishing.py` (from Task 2) gains:
    - `publish_all(client, version_id) -> Response`. It publishes every unpublished block in order and
      returns the last response.
    - It asserts that the version has at least one block. A test that published an empty version gets a
      block instead.

- [ ] **Step 1: Write the failing tests** in `test_block_publish.py`.
  - `test_publish_first_block`: the version becomes `published` and `published_at` is set. The block's
    `published_at` is set and its order is 1.
  - `test_publish_out_of_order_refused`: publishing block 2 first answers 409
    `Publish block 1 "<title>" first.` Nothing changes.
  - `test_stale_editor_refused` (Review Focus 1): blocks 1 and 2 are published. Unpublish block 2
    (from Task 4; until then, clear `published_at` in the test). Then publishing block 3 answers 409 naming
    block 2.
  - `test_checks_per_block`: a block with no sequence, a sequence with no item, and an incomplete quiz each
    answer 409 with today's sentences. The block stays unpublished. Incomplete content in a *later* block
    does not stop publishing this one.
  - `test_order_after_gap` (Review Focus 5): orders are [1, 3], with 1 and 3 published (set directly). A
    block is added and published, and its order becomes 4.
  - `test_order_fixed_after_publish`: reordering the unpublished blocks never changes a published order.
  - `test_two_publishes_at_once`: two threads publish the same next block. Exactly one succeeds; the other
    answers 409 `This block is already published.`
  - `test_publish_asks_on_block_change`: another admin edits an item in the block after base N.
    `X-Mathion-Base: N` answers 412 with `unit: "block"`.
  - `test_no_ask_for_other_block`: an edit in another block does not refuse.
  - `test_first_block_checks_settings`: another admin changed the label after settings base S. The first
    block's publish with `X-Mathion-Settings-Base: S` answers 412 with `unit: "settings"`. The second
    block's publish ignores the header.
  - `test_publish_raises_nothing`: the version's and the block's numbers are unchanged.
  - `test_publish_renders_block_and_first_info`: the block's item HTML and its references are rebuilt, and on
    the first block also the version info. (Block-info references join this test in Task 8.)
  - `test_archived_or_disabled_refused`: an archived version answers 409, a disabled one 403.
  - `test_old_route_gone`: `POST /api/versions/{id}/publish` answers 404 or 405.

- [ ] **Step 2: Run them.** Expected: FAIL (no route).

- [ ] **Step 3: Implement `publish_block`.** Steps, in this order:
  1. `lock_draft` on the version, then fresh reads.
  2. `require_course_admin`.
  3. `check_base(db, block, base, uid, "block", TREE)`. If no block is published yet, also
     `check_base(db, version, settings_base, uid, "settings")`.
  4. Disabled: 403. Archived: 409.
  5. A published block answers 409 `This block is already published.` Otherwise the first unpublished block
     by `(order, id)` must be this block.
  6. `_check_block`, then `_render_block`. Questions are locked first, ascending (D12), as today. App items
     are skipped in the markdown sync, as today.
  7. `block.order = last_published_order + 1`, then set `published_at`.
  8. On the first block: render the version info and its references, set the version to `published` with
     `published_at`, and `bump_content_updated_at`.

- [ ] **Step 4: Migrate the tests.**
  - Switch `seed_publishable_version` and every `/api/versions/{id}/publish` call to `publish_all`.
  - Tests of whole-version publish checks in `test_versions.py` become block cases in `test_block_publish.py`,
    or are deleted where a block case already covers them. List each in the ledger.

- [ ] **Step 5: Run the new file, then the whole backend suite.** Expected: PASS.

- [ ] **Step 6: Commit** — `feat(block-publishing): publish a version block by block`

### Task 4: Unpublishing the last block, and the student-side lock

**Files:**
- Modify:
  - `backend/mathion/api/versions.py`: remove `revert_version`; add `unpublish_block`
  - `backend/mathion/api/advisory.py`: `LOCK_NS_BLOCK = 5` and `advisory_xact_lock_shared`
  - `backend/mathion/api/student.py` (`track_item`), `quiz.py` (`submit_quiz`) and `mini_projects.py`
    (`create_mini_project`)
  - Tests that post `/revert` (11 calls) become unpublish cases or are deleted (ledger)
  - `backend/tests/test_change_numbers.py`: the route table loses revert and gains
    `POST /api/blocks/{id}/unpublish`
  - `backend/tests/test_co_admin_main_only.py:18`: the `revert` row becomes an unpublish row
- Test: `backend/tests/test_block_unpublish.py`; `backend/tests/test_concurrency_block_publish.py`

**Interfaces:**
- Consumes: from Task 2, `block_mode`; from Task 3, `tests/publishing.py`.
- Produces:
  - `advisory_xact_lock_shared(db, namespace, *ids)`, the shared form of `advisory_xact_lock`, using the same
    key.
  - `POST /api/blocks/{block_id}/unpublish` returns `VersionResponse`. Main admin only (`require_main_admin`).
  - `lock_block_for_students(db, block_id) -> bool` in `block_state.py`. It takes the shared block lock, then
    re-reads `published_at` with a fresh `SELECT`. It returns True when the block is published.
  - Interleave hook labels: `unpublish_checked`, `track_first_row`, `quiz_first_row`, `mp_create_checked`,
    `run_create_checked` and `enroll_checked` (the last two are used in Task 7).

- [ ] **Step 1: Write the failing tests.**
  - `test_block_unpublish.py`:
    - `test_co_admin_refused`: on a block with a student's state row, a co-admin gets 403
      `Only the main admin can do this`, never the student count.
    - `test_not_last_refused`.
    - `test_student_row_refuses`: one enrolled student, active and then inactive, with a state row on one of
      the block's items. The answer is 409 `1 student has opened this block, so it stays published.`
    - `test_admin_rows_do_not_count`: the main admin, a co-admin and a superuser, each enrolled and each with a
      state row. Unpublish succeeds.
    - `test_unpublished_refused`: `This block is not published.`
    - `test_mini_project_refuses`: a draft mini-project on the block.
    - `test_only_block_refused_with_run`, and `test_only_block_refused_with_enrollment` (no run, one inactive
      enrolment).
    - `test_unpublish_last_makes_draft`: state is `created`, `published_at` is cleared, and the settings are
      editable again.
    - `test_order_kept`: the block keeps its order, and publishing it again gives the same order.
    - `test_archived_refused`.
    - `test_old_revert_gone`.
  - `test_concurrency_block_publish.py`: each pair runs in both orders with the `interleave_hook` threads
    pattern (`tests/test_concurrency_draft_lock.py`):
    - unpublish against a first track;
    - unpublish against a first quiz submit;
    - unpublish against a mini-project create.

    The end state never holds a state row or a mini-project on an unpublished block. The loser of each race
    gets its normal refusal: a 404 `Item not found` for the student, or the 409 for Unpublish.
    `test_student_not_blocked_by_draft_lock`: while one thread holds `lock_draft` on the version, a first
    track in a published block completes.

- [ ] **Step 2: Run them.** Expected: FAIL.

- [ ] **Step 3: Implement.**
  - `unpublish_block` takes these locks in order:
    1. `advisory_xact_lock(LOCK_NS_ENROLLMENT, course_id)`;
    2. `lock_draft(version)`;
    3. `advisory_xact_lock(LOCK_NS_BLOCK, block_id)`.

    Then `require_main_admin` comes before any count. Then it runs the B3 checks, the counts inside the
    locks, and clears `published_at`. On the last block the
    version becomes `created` and `published_at` is cleared.
  - The student-work count is the distinct users with a `UserItemState` on the block's items who have any
    `StudentEnrollment` on the version. Users with a `CourseAdmin` row on the course and superusers are
    excluded.
  - `track_item` and `submit_quiz`, when the user has no row yet, call `lock_block_for_students` before the
    insert. False gives 404 `Item not found`.
  - `create_mini_project` calls it after its existing checks. False gives 409 `Mini-projects can only be made for published blocks.`

- [ ] **Step 4: Run both files, then the whole backend suite.** Expected: PASS.

- [ ] **Step 5: Commit** — `feat(block-publishing): unpublish the last block while nobody used it`

### Task 5: Version actions and what the editor is told

**Files:**
- Modify:
  - `backend/mathion/api/versions.py`: `archive_version`, `disable_version`, `delete_version` and
    `list_versions`
  - `backend/mathion/api/content.py` (`get_admin_tree`)
  - `backend/mathion/schemas.py`: `VersionResponse`, `BlockResponse`
- Test: `backend/tests/test_versions.py`, `backend/tests/test_admin_tree.py` (add cases)

**Interfaces:**
- Produces:
  - `VersionResponse` gains `block_count: int` and `published_block_count: int` (filled by `list_versions`
    and the publish routes; 0 by default).
  - `BlockResponse` gains `published_at: datetime | None`.
  - The admin tree:
    - each block gains `published_at` (ISO or null) and `tree_change`
      (`mark_json(block, names, TREE)`);
    - the version gains `run_count: int | None`: the number of runs on it for the main admin and superusers,
      null for a co-admin (call 9).

- [ ] **Step 1: Write the failing tests.**
  - `test_archive_takes_draft_lock`: hold `lock_draft` in a thread. Archive waits, then succeeds.
  - The same test for disable.
  - `test_archive_with_unpublished_blocks`: the version is archived, and its unpublished blocks keep no
    publish time.
  - `test_delete_version_with_runs`: a draft with a run (made directly) answers 409
    `Runs use this version, so it cannot be deleted.`, not a 500.
  - `test_list_versions_counts`: `block_count` 4 and `published_block_count` 2.
  - `test_admin_tree_block_fields`: `published_at`, `tree_change.no`, and `run_count` on the version.
  - `test_run_count_hidden_from_co_admin`: a co-admin gets `run_count: null`.

- [ ] **Step 2: Run them.** Expected: FAIL.

- [ ] **Step 3: Implement.**
  - `lock_draft` first in archive and disable.
  - The run-exists check in delete.
  - Counts in `list_versions` in one grouped query.
  - The admin-tree fields.

- [ ] **Step 4: Run the files, then the whole backend suite.** Expected: PASS.

- [ ] **Step 5: Commit** — `feat(block-publishing): version actions and block facts for the editor`

### Task 6: Students see published blocks only

**Files:**
- Modify:
  - `backend/mathion/api/content.py` (`build_version_content`)
  - `backend/mathion/api/preview.py`
  - `backend/mathion/api/student.py`: `get_state_json`, `track_item` and `my_courses`
  - `backend/mathion/api/quiz.py` (`_check_quiz_access`)
  - `backend/mathion/api/student_mini_projects.py`: `_resolve_block` and the list
- Test: `backend/tests/test_student_published_blocks.py`

**Interfaces:**
- Produces:
  - `build_version_content(db, version, published_only: bool = True) -> dict`. Each block carries
    `published_at`. Preview passes `published_only=False`.
  - `published_item_or_404(db, item_id) -> tuple[Item, Block]` in `block_state.py`. It answers 404
    `Item not found` when the item's block is unpublished.

- [ ] **Step 1: Write the failing tests.** A version with block 1 published and block 2 not, and an enrolled
  student:
  - `test_content_hides_unpublished`, also for an archived version (Review Focus 3).
  - `test_preview_shows_all_with_times`.
  - `test_track_submit_reveal_404`: all three answer 404 `Item not found` for an item of block 2, for the
    student, the main admin and a superuser.
  - `test_state_lists_published_items_only`.
  - `test_my_courses_totals_published_only`: the totals count block 1's items only.
  - `test_mini_project_routes_same_answer`: the detail route for block 2's slug and for a made-up slug give
    the same status and body.
  - `test_track_across_publish` (Review Focus 4): track an item of block 1, publish block 2, track the same
    item again. Both answer 200. `/content` now has two blocks.

- [ ] **Step 2: Run it.** Expected: FAIL.

- [ ] **Step 3: Implement** the filters. Use `Block.published_at.is_not(None)` in every student query listed
  above.

- [ ] **Step 4: Run the file, then the whole backend suite.** Expected: PASS.

- [ ] **Step 5: Commit** — `feat(block-publishing): students see published blocks only`

### Task 7: Runs, enrolment and teachers

**Files:**
- Modify:
  - `backend/mathion/api/runs.py`: `create_run`, `publish_run`, and a new `list_run_versions`
  - `backend/mathion/schemas.py` (`RunCreate`)
  - `backend/mathion/api/enrollment.py`: remove `enroll_student` and `enroll_batch`;
    `_enroll_user` refuses
  - `backend/mathion/api/lookups.py`: remove `get_newest_published_version`
  - `backend/mathion/api/blocks.py` (`list_blocks`)
  - `backend/mathion/api/dashboard.py`: `_load_sequences`, `_load_quiz_max_per_sequence`,
    `_load_student_aggregates` and `_resolve_sequence_in_version`
  - Tests that post the removed enrol routes (about 25–36 calls; the ledger records the real count) move to
    `tests/publishing.py::enroll_direct`
  - `backend/tests/test_concurrency_enrollment.py` (imports `enroll_student`, `enroll_batch` and
    `get_newest_published_version` at lines 21–22):
    - `test_enroll_student_wiring_and_ordering` (:583) and `test_enroll_batch_wiring_ordering_and_email_order`
      (:603) are deleted with their routes.
    - `test_cross_endpoint_buggy_order_deadlocks` (:379) stays. Its inline `enroll_buggy` copy replaces the
      `get_newest_published_version` lookup (:408) with the fixture's version, read directly.
    - `test_cross_endpoint_shipped_order_both_complete` (:465) is rewritten: `add_student` against
      `create_run`, both complete.
    - The shared helper `_course_two_versions_two_runs` (:32-55) gives `v2` a block with `published_at` set,
      and sets `v2` to `published` with a `published_at`, as a real version would be. Its docstring says
      so. The eight tests that use it would otherwise get the new 409.
    - New wiring tests in the file's style: `create_run` takes namespace 0. `unpublish_block` takes 0, then 4,
      then 5.
    - The other tests stay.
  - Every other test that adds students to, publishes or creates a run on a version with no published block
    gets a published block. Find them with two greps over the tests, for directly built `CourseVersion(` rows and
    for directly built `Run(` rows, and list them in the ledger. Candidates: `tests/test_teaching.py:26-31`, `tests/test_run_permissions.py:14`,
    `tests/test_superuser_users.py:44,180`.
  - Tests that create runs without `version_id` (about 98 posts in 21 files, most split over two lines, and
    `tests/conftest.py:587` and `:798`) move to `tests/publishing.py::new_run`
  - `tests/test_co_admin_run_access.py:212-221`: classify `run-versions` as main admin only; drop the enrol
    routes. The run-create body at `:77` gains `version_id`, or the co-admin gets 422 instead of 403.
- Test: `backend/tests/test_run_versions.py`, `backend/tests/test_teacher_published_blocks.py`

**Interfaces:**
- Produces:
  - `GET /api/courses/{course_id}/run-versions` returns a list of `VersionResponse` with counts.
    - Who: the main admin and superusers (`require_main_admin`).
    - Which: enabled, not archived, `published_block_count >= 1`.
    - Order: newest `published_at` first.
  - `RunCreate.version_id: int` (required).
  - `tests/publishing.py::enroll_direct(db, email, version_id) -> StudentEnrollment` creates the user and
    enrols directly through `_enroll_user`.
  - `tests/publishing.py::new_run(client, course_id, **fields) -> Response` posts a run on the first version
    `run-versions` returns, with `title`, `start_date` and `end_date` defaulted.

- [ ] **Step 1: Write the failing tests.**
  - `test_run_versions.py`:
    - `test_lists_eligible_newest_first`: excludes a draft, a disabled version, an archived version, and a
      published version with no blocks (Review Focus 2).
    - `test_create_run_on_older_version`.
    - `test_create_run_refusals`:
      - a missing version: 404 `Version not found`;
      - a version of another course: 400 `Version belongs to a different course`;
      - a disabled one: 409 `Cannot create run on a disabled course version`;
      - an archived one: 409 `Cannot create run on an archived course version`;
      - one with no published block: 409 `No block of this version is published yet.`
    - `test_run_versions_main_admin_only`: a co-admin gets 403.
    - `test_add_students_refused_when_nothing_published`: a run made directly on a draft. Adding one student
      or a batch answers 409 `No block of this run's version is published yet.` `publish_run` answers the
      same.
    - Race: `run_create_checked` and `enroll_checked` each against an unpublish of the only block, in both
      orders. No run and no enrolment is ever left on a version with nothing published.
    - `test_old_enroll_routes_gone`.
  - `test_teacher_published_blocks.py`:
    - `test_blocks_list_filtered_for_teacher`: a teacher of the run gets the published blocks only, and the
      main admin gets every block, each with `published_at`.
    - `test_dashboard_progress_published_only`, and `test_dashboard_drilldown_unpublished_404`.
    - `test_mini_project_for_unpublished_refused`.
    - `test_mini_project_title_uses_stored_order` (Review Focus 5): orders [1, 3]. Publish a new block
      (order 4) and create its mini-project. The title is `Mini project for Block 4`, and its first
      submission file name differs from block 3's.

- [ ] **Step 2: Run them.** Expected: FAIL, apart from `test_mini_project_for_unpublished_refused` (Task 4)
  and the title test (Task 3), which pass already and stay as guards.

- [ ] **Step 3: Implement.**
  - `create_run`: take `LOCK_NS_ENROLLMENT` on the course, then check the chosen version.
  - `_enroll_user` and `publish_run`: check for a published block after the enrolment lock (they hold it
    already).
  - Filters on `published_at` in the listed teacher queries.

- [ ] **Step 4: Run the files, then the whole backend suite.** Expected: PASS.

- [ ] **Step 5: Commit** — `feat(block-publishing): runs pick a version with a published block; teachers see published blocks`

### Task 8: Files students may get

**Files:**
- Create: `backend/mathion/api/asset_refs.py`;
  `backend/alembic/versions/d7f3a9c5e2b1_rebuild_asset_references.py` (down_revision `c4e8b2f6a1d9`)
- Modify:
  - `backend/mathion/markdown.py` (`own_asset_names`)
  - `backend/mathion/api/assets.py`: `upload_asset` and `serve_asset`
  - `backend/mathion/api/blocks.py`: `create_block` and `update_block` sync block-info references
  - `backend/mathion/api/versions.py` (`_render_block`): also syncs the block info's references
  - `backend/mathion/api/asset_render.py`: `sync_asset_references` accepts `{"block_id": x}` and adds
    own-address names
- Test: `backend/tests/test_student_files.py`; `backend/tests/test_migration_asset_references.py`

**Interfaces:**
- Produces:
  - `own_asset_names(text: str, version_id: int) -> set[str]` in `markdown.py`. It returns the names from link
    and image targets whose path is `/assets/<version_id>/<name>`, absolute (any host) or root-relative.
  - `rebuild_version_references(db, version_id) -> None` in `asset_refs.py`. It deletes the version's
    reference rows and adds them again from:
    - the version info;
    - every block's info;
    - every non-app item's `content_md`;
    - every question's text and explanation;
    - every app item's `script_url`.

    A name with no file is skipped, never a 422. It never deletes an asset.
  - `student_may_get(db, version_id, asset_id) -> bool`. True when a reference exists from:
    - the version info;
    - or block info, an item, or a question whose block is published.

- [ ] **Step 1: Write the failing tests.**
  - `test_student_files.py`:
    - `test_unpublished_only_file_refused`
    - `test_unreferenced_file_refused`
    - `test_shared_file_served`
    - `test_reuploaded_file_served`: force-delete and upload again a picture that a published page uses
    - `test_own_address_link_served`, for item content and for block info
    - `test_block_info_reference_from_create`: a block created with an own-address link in its info, then
      published, serves the file with no upload in between
    - `test_app_script_survives_rebuild`: an app in a published block, then an unrelated upload, then the
      script is uploaded again; the script is still served
    - `test_admin_and_teacher_get_any_file`
    - `test_refusal_is_404`: a refused file answers like a missing one
  - `test_migration_asset_references.py`:
    - `test_rebuild_restores_lost_reference`: a reference row deleted before the upgrade exists after it.
    - `test_app_script_reference_kept`.
    - `test_missing_file_skipped`.

- [ ] **Step 2: Run them.** Expected: FAIL.

- [ ] **Step 3: Implement.**
  - `upload_asset` takes `lock_draft` and calls `rebuild_version_references` before its commit.
  - `serve_asset`: students, meaning everyone who is not an admin, superuser or run teacher, get a file only
    when `student_may_get`. Otherwise they get 404 `Asset not found`.
  - The migration repeats the rebuild in plain SQL, with `mathion.markdown.extract_asset_filenames` and
    `own_asset_names` as its only imports.

- [ ] **Step 4: Run both files, then the whole backend suite.** Expected: PASS.

- [ ] **Step 5: Commit** — `feat(block-publishing): students get files of published blocks only`

### Task 9: Seeds

**Files:**
- Modify: `backend/scripts/seed_demo.py:99`, `seed_runmgmt_smoke.py:57`, `seed_site_demo.py:485-489`,
  `seed_teaching_smoke.py`, `seed_teaching_dashboards_smoke.py`, and any other `seed_*.py` that sets
  `state="published"`.

- [ ] **Step 1:** Every block of a version a seed marks `published` gets the version's `published_at`.
  `seed_site_demo.py` keeps its mini-projects on published blocks.
- [ ] **Step 2: Check.** `grep -n 'state="published"' backend/scripts/seed_*.py` shows only versions whose
  blocks the script also stamps. Each seed is then run against a throwaway database, only with the owner's
  yes (Task 14); until then, `python -m py_compile` on each file.
- [ ] **Step 3: Commit** — `chore(block-publishing): seeds publish their blocks`

### Task 10: Client data and per-block rights

**Files:**
- Modify:
  - `frontend/src/lib/types.ts`: `AdminTreeBlock`, `AdminTreeVersion`, `Version`, `BlockContent`,
    `BlockResponse` and `RunCreateRequest`
  - `frontend/src/lib/versionPermissions.ts`
  - `frontend/src/components/editor/BlockAccordion.svelte`, `SequenceAccordion.svelte`,
    `ItemEditorModal.svelte` and `quiz/QuizBody.svelte`
  - `frontend/src/pages/editor/VersionEditPage.svelte`: `reorderBlock`, the transition bar, `transitionText`
    and `mainOnly`
    - Its own version-level checks of `perms.canEditStructure` change too. The add-block ones (lines ~460,
      497, 511 and 799) read `canAddBlock`. The item delete (~341) reads
      `blockPermissions(version, itemsBlock).canEditStructure`.
  - `frontend/src/lib/checkedWrites.ts`: remove `publishVersion`
  - `frontend/src/lib/editorReasons.ts`: `structureReason(version, block)` checks in this order, with the
    file's rule (state before disabled):
    1. archived version: `Archived versions are read-only`;
    2. published block: `This block is published: it can only be corrected, not restructured.`;
    3. disabled version: `Enable the version first`;
    4. otherwise nothing.

    `Only a created version can change its structure` goes.

    Its callers and `frontend/src/tests/editorReasons.test.ts:40` and `ItemEditorModal.svelte.test.ts:1532`
    pass the block.
  - `frontend/src/tests/checkedWrites.test.ts:17` and `frontend/src/tests/checkedWritesScan.test.ts:16`: the
    old publish name and address go (Task 11 adds the new ones)
- Create: `frontend/src/lib/blockPublishing.ts` (`archiveNote`; Task 11 adds the texts)
- Test (all in `frontend/src/tests/`): `versionPermissions.test.ts`, `blockPublishing.test.ts`,
  `BlockAccordion.svelte.test.ts`, `VersionEditPage.svelte.test.ts`. The existing Publish and Revert tests in
  `VersionEditPage.svelte.test.ts` move to Task 11's strip tests or are deleted (ledger).

**Interfaces:**
- Produces:
  - Types:
    - `AdminTreeBlock.published_at: string | null` and `AdminTreeBlock.tree_change: ChangeMark`
    - `AdminTreeVersion.run_count: number | null`
    - `Version.block_count: number` and `Version.published_block_count: number`
    - `BlockContent.published_at?: string | null`
    - `BlockResponse.published_at: string | null`
    - `RunCreateRequest.version_id: number`
  - `blockPermissions(v: {state; is_disabled}, b: {published_at: string | null}): VersionPermissions`. It is
    the version's rights, with these two changed:
    - `canEditStructure = !v.is_disabled && v.state !== 'archived' && b.published_at === null`;
    - `canEditTextFields = !v.is_disabled && v.state !== 'archived'`.
  - `versionPermissions` drops `canPublish` and `canRevert`. `canAddBlock = !disabled && state !== 'archived'`.
  - `archiveNote(blocks: AdminTreeBlock[], runCount: number | null): string`, in `lib/blockPublishing.ts`.
    It returns the exact archive sentences from Global Constraints, or `''`. A null count adds no run
    sentence.

- [ ] **Step 1: Write the failing tests.**
  - `versionPermissions.test.ts`: the `blockPermissions` matrix (created / published / archived version ×
    published / unpublished block × disabled).
  - `archiveNote` cases for one, two and three unpublished blocks, and for 0, 1 and 2 runs.
  - `BlockAccordion`: a published block hides its sequence add, arrows and trash, and keeps its pencil. An
    unpublished block in a published version shows them.
  - `VersionEditPage`:
    - `the bar has no Publish or Revert`;
    - `the archive confirm names unpublished blocks and runs`;
    - `arrows move unpublished blocks only and send only them`. The request names only unpublished ids.
    - `a published version offers Add block`.
    - `an item in an unpublished block of a published version can be deleted`.
  - `QuizBody`: the published-key question appears for a quiz in a published block, not for one in an
    unpublished block of a published version.

- [ ] **Step 2: Run `npm test`.** Expected: the new tests FAIL.

- [ ] **Step 3: Implement.** The accordions, the item window and the quiz body compute their rights from
  `blockPermissions(version, block)`. The item window finds its block through the route's block id.

- [ ] **Step 4: Run `npm test` and `npm run check`.** Expected: green, 0 errors.

- [ ] **Step 5: Commit** — `feat(block-publishing): the editor's rights come from each block`

### Task 11: Publish and Unpublish on the blocks

**Files:**
- Create: `frontend/src/components/editor/BlockPublishStrip.svelte`
- Modify:
  - `frontend/src/lib/blockPublishing.ts`: `publishText` and `unpublishText`
  - `frontend/src/lib/changedElsewhere.svelte.ts` (`sendChecked`): `send` also gets the question it answers
  - `frontend/src/lib/checkedWrites.ts`: `publishBlock` and `unpublishBlock`
  - `frontend/src/tests/checkedWrites.test.ts` and `checkedWritesScan.test.ts`: add `publishBlock` and the
    address `/api/blocks/${…}/publish`
  - `BlockAccordion.svelte`: renders the strip under the header, above `TreeAskRow`
  - `frontend/scripts/visual-refresh-gate.sh`
- Test (in `frontend/src/tests/`): `BlockPublishStrip.svelte.test.ts`, `changedElsewhere.svelte.test.ts`,
  `VersionEditPage.svelte.test.ts`

**Interfaces:**
- Consumes: from Task 10, `AdminTreeBlock.published_at`, `tree_change` and `blockPermissions`; from co-admins,
  `sendChecked`, `withLastChange` and `mainOnlyReason`.
- Produces:
  - `sendChecked`'s `send` becomes `send(base: number, answered?: Changed) => Promise<…>`. `answered` is the
    412 that "… anyway" answers, undefined on the first send. Every existing caller ignores it.
  - `publishBlock(blockId: number, base: number, settingsBase?: number): Promise<Version>`. It sends
    `X-Mathion-Base`, plus `X-Mathion-Settings-Base` when given.
  - The strip keeps both numbers. When `answered.unit === 'settings'`, only the settings number becomes
    `answered.no`; otherwise only the block number does.
  - `unpublishBlock(blockId: number): Promise<Version>`.
  - `publishText(n, title, first): string` and `unpublishText(n, title): string`, in `blockPublishing.ts`.
  - Props of `BlockPublishStrip`:
    - `block: AdminTreeBlock`
    - `n: number` (position)
    - `isNext: boolean` (first unpublished)
    - `isLast: boolean` (last published)
    - `isFirstBlockOfVersion: boolean`
    - `version: AdminTreeVersion`
    - `isMainAdmin: boolean`
    - `busy: boolean`
    - `ask: InPlaceAsk`
    - `onDone: () => void` (reloads the tree)

- [ ] **Step 1: Write the failing tests** in `BlockPublishStrip.svelte.test.ts`.
  - `shows Published date or Draft`.
  - `only the next block shows Publish block N`. No button in an archived or disabled version.
  - `Publish confirms with the exact text, the first-block sentence and the last writer`.
  - `Publish sends the block's tree number and, first time, the settings number`.
  - `a 412 asks Publish anyway? in place`.
  - `Publish anyway after a settings question resends the same block number and the new settings number, and publishes`.
  - `Publish anyway after a block question keeps the settings number`.
  - In `changedElsewhere.svelte.test.ts`: `send gets the answered question on the resend and nothing on the first send`.
  - `a 409 out-of-order shows the server's sentence and reloads` (Review Focus 1).
  - `Unpublish only on the last published block`.
  - `Unpublish greyed for a co-admin with the main-admin tip`.
  - `Unpublish refusal shows the server's sentence`.
  - `Unpublish sends no base`.
  - Rebuilt from the version-Publish tests Task 10 deleted (ledger, Task 10 rulings):
    - `a dirty field does not block Publish; the question replaces the strip and warns`;
    - `Publish works for a co-admin`;
    - `Cancel on "Publish anyway?" reloads the tree; focus back on Publish`;
    - `a version switch under "Publish anyway?" moves no focus onto the new version`;
    - `a 403 "main admin only" or a 409 on Publish anyway shows today's message`.

- [ ] **Step 2: Run `npm test`.** Expected: FAIL.

- [ ] **Step 3: Implement** the strip and the two calls.
  - Pin the new CSS rules in the gate and bump `EXPECTED_CHECKS`.
  - Run the Svelte autofixer on the new component.

- [ ] **Step 4: Run `npm test`, `npm run check` and the gate (`zsh frontend/scripts/visual-refresh-gate.sh`).**
  Expected: all green, and the gate shows ALL PASS with the new count.

- [ ] **Step 5: Commit** — `feat(block-publishing): publish and unpublish on each block`

### Task 12: The versions page and runs

**Files:**
- Modify:
  - `frontend/src/components/editor/VersionBadges.svelte`, used by `VersionsPage.svelte:510` and the editor
    heading
  - `frontend/src/components/runs/NewRunModal.svelte` and `frontend/src/pages/runs/RunListPage.svelte`
  - `frontend/src/lib/runs.ts` (`listRunVersions`)
  - `frontend/src/pages/runs/RunDetailPage.svelte`
  - the gate, if CSS is added
- Test (in `frontend/src/tests/`): `VersionBadges.svelte.test.ts`, `NewRunModal.svelte.test.ts`,
  `RunListPage.svelte.test.ts`, `RunDetailPage.svelte.test.ts`

**Interfaces:**
- Consumes: from Task 7, `GET /api/courses/{id}/run-versions` and `RunCreate.version_id`.
- Produces:
  - `listRunVersions(courseId): Promise<Version[]>`.
  - VersionBadges props `{state, isDisabled, blockCount, publishedCount, outlined?}`.
  - `NEW_RUN_REASON = 'Publish the first block of a course version before creating a run.'`

- [ ] **Step 1: Write the failing tests.**
  - Badges:
    - `Draft`;
    - `2 of 4 blocks published`;
    - `Published` (4 of 4, and 0 of 0 when published — Review Focus 2);
    - `Archived`;
    - `disabled` unchanged.
  - NewRunModal:
    - `lists the server's run versions, newest preselected`;
    - each option reads `<label> · 2 of 4 blocks published` or `<label> · Published`;
    - `sends the chosen version_id`.
  - RunListPage: `New run is offered when run-versions is not empty`, using the reason above otherwise.
  - RunDetailPage: `tabs and the mini-project picker list published blocks only`, even when the list holds an
    unpublished block (the main admin's case).

- [ ] **Step 2: Run `npm test`.** Expected: FAIL.

- [ ] **Step 3: Implement.**
  - The modal uses the page's existing select style.
  - RunDetailPage filters `blocks` on `published_at !== null` right after `listBlocks`.

- [ ] **Step 4: Run `npm test`, `npm run check` and the gate.** Expected: green.

- [ ] **Step 5: Commit** — `feat(block-publishing): version states with block counts; runs pick their version`

### Task 13: The student page and Live preview

**Files:**
- Modify:
  - `frontend/src/lib/coverage.svelte.ts` (`createCoverageTracker`: an `onGone` option)
  - `items/PageItem.svelte`, `items/VideoItem.svelte` and `items/InteractiveAppItem.svelte`: pass `onGone`
  - `items/QuizItem.svelte` (`submit`'s catch): a quiz has no tracker, so a 404 `Item not found` on submit is
    its own "gone" signal (Codex M4)
  - `frontend/src/stores/currentCourse.svelte.ts` (`reloadCourse`)
  - `frontend/src/components/course/BlockGroup.svelte`: the `Not published yet` mark when
    `block.published_at === null`
  - the gate
- Test (in `frontend/src/tests/`): `coverage.test.ts`, `BlockGroup.svelte.test.ts`, `QuizItem.svelte.test.ts`

**Interfaces:**
- Produces:
  - `createCoverageTracker(itemId, opts & {onGone?: () => void})`. On a 404 it stops, like the 403 latch, and
    calls `onGone` once.
  - `reloadCourse(): Promise<void>`. It reloads the current course quietly, with no loading screen.

- [ ] **Step 1: Write the failing tests.**
  - `a 404 on track stops the tracker and calls onGone once`.
  - `a 403 still only stops`.
  - `BlockGroup marks an unpublished block in preview`, and `no mark on a published block`. Student content
    never has unpublished blocks.
  - `a quiz submit answered 404 Item not found clears the draft and reloads the course quietly`: no toast,
    no restored draft, the draft cleared, `reloadCourse` called once, focus not repaired and nothing throws.
  - `the 404 after the student opened another course`: no restored draft, the draft cleared, no toast, no reload.
  - `the 404 for another student's send`: nothing changes (no restore, no clear, no toast, no reload).
  - `another submit error still restores the draft and toasts`. Add `reloadCourse: vi.fn()` to the existing
    `vi.mock` factory in `QuizItem.svelte.test.ts` (it spreads the real module) and clear it in `beforeEach`.

- [ ] **Step 2: Run `npm test`.** Expected: FAIL.

- [ ] **Step 3: Implement.** The three item components pass `onGone: () => reloadCourse()`. `QuizItem`'s
  catch, on `ApiError` 404 with detail `Item not found` (`ITEM_NOT_FOUND`, backend/mathion/api/block_state.py):
  never restore the draft and never toast; if `sendStillOwned(held)`, `clearDraft(id)`; if also `sameCourse()`
  and `currentCourse.value !== null` (the 409 branch's guard), `reloadCourse()`. The `finally` skips the focus
  repair on this path, since the reload removes the quiz; focus falls to the page as with the tracker's
  `onGone`. Opening a quiz writes no row, so its block can be unpublished while a student writes a first
  answer. Live preview never reaches this path: its source turns a 404 into `PREVIEW_GONE`.

- [ ] **Step 4: Run `npm test`, `npm run check` and the gate.** Expected: green.

- [ ] **Step 5: Commit** — `feat(block-publishing): the student page reloads quietly; preview marks unpublished blocks`

### Task 14: Docs, the dev database and the browser pass

**Files:**
- Modify:
  - `PROJECT.md`: lines 23–35 (version states), 50 (blocks), 110 (quizzes) and 180 (co-admins: "revert"
    becomes "unpublish")
  - `site/authoring.html`: the publishing section
  - the ledger

- [ ] **Step 1: Docs.**
  - PROJECT.md describes publishing by block, in plain words: blocks in order, frozen once published,
    unpublish of the last untouched block by the main admin, and runs on a version with a published block.
  - `site/authoring.html` says the same in its publishing section.
  - `teaching.html` waits for `docs/backlog/website-roles-and-block-publishing.md`.
- [ ] **Step 2: Ask the owner before upgrading the dev database.**
  - Only with a yes: `cd backend && .venv/bin/alembic upgrade head`.
  - Report the tie lines it prints, if any.
- [ ] **Step 3: Browser checks with agent-browser** (dev servers on 127.0.0.1, `MATHION_ASSET_PATH` set),
  one at a time. Check `window.__p2` before any write click.
  1. Publish blocks 1 and 2 of a draft. The strip, the date and the badge update.
  2. Out of order: a second tab whose editor is stale.
  3. Unpublish block 2.
  4. A co-admin sees Unpublish greyed with the tip.
  5. A new run on an older version.
  6. A student sees block 1 only, and a file of block 2 answers 404.
  7. Preview marks block 2.
  8. The archive confirm sentence.

  Safari-specific checks only go to the owner, one step at a time.
- [ ] **Step 4: Commit** — `docs(block-publishing): PROJECT.md and the authoring page`

### Task 15: Block publishing on the header row

Design: `docs/superpowers/specs/2026-12-09-block-header-publish-design.md` (approved by the owner 2026-12-09,
after the Task 14 Safari step). It changes B7's look only: no rule, server or text changes.

**Files:**
- Modify:
  - `frontend/src/components/editor/AccordionHeader.svelte`: two optional spots;
  - `frontend/src/components/editor/BlockPublishStrip.svelte`: the pill and the button go into the header, and
    the strip line goes;
  - `frontend/src/components/editor/BlockAccordion.svelte`: the header is drawn through the strip;
  - `frontend/scripts/visual-refresh-gate.sh`: pins and `EXPECTED_CHECKS`.
- Test: `frontend/src/tests/accordionHeader.svelte.test.ts`, `BlockPublishStrip.svelte.test.ts`,
  `BlockAccordion.svelte.test.ts`.

**Interfaces:**
- `AccordionHeader` gains `status?: Snippet` and `action?: Snippet`.
  - `status` is drawn inside the toggle, right after the title, and is the toggle's `aria-describedby`; `action`
    is drawn directly before the arrows (after the pencil, which keeps its place). As built, by ruling.
  - Neither is drawn while the title is being renamed.
  - Without them the row is as today.
- `BlockPublishStrip` gains `header: Snippet<[status: Snippet, action: Snippet | undefined]>`.
  - It renders `{@render header(pill, button)}`, then its `TreeAskRow`, and no line of its own.
  - `button` is undefined when the block shows neither Publish nor Unpublish, or while its own question is open
    (as today the strip hid then).
- `BlockAccordion` defines its `AccordionHeader` call once, as a snippet taking (status, action). With a version
  it renders it through `BlockPublishStrip`; without one, directly with no spots.

- [ ] **Step 1: Write the failing tests.**
  - `accordionHeader`:
    - "draws the status spot after the title and the action spot before the arrows": DOM order is
      title, status element, pencil, action element, up, down, trash, chevron.
    - "draws neither spot while renaming".
    - "a row without spots is unchanged": a sequence row has no extra element.
  - `BlockPublishStrip`, through a header snippet:
    - "the pill reads Draft, grey (`pub-pill`, no `on`)" and "the pill reads Published 09 Dec 2026 (`pub-pill on`)";
    - "Publish shows the text Publish and the name Publish block 2";
    - "the question opens on its own row under the header: the pill stays, the button goes";
    - "Unpublish for a co-admin is disabled with the main-admin tip" (moved, same assertion);
    - every existing strip test still passes through the new mount.
  - `BlockAccordion`:
    - "the block's header row carries the pill and Publish";
    - "no `.pub-strip` line is drawn".
- [ ] **Step 2: Run them.** `cd frontend && npx vitest run src/tests/accordionHeader.svelte.test.ts
  src/tests/BlockPublishStrip.svelte.test.ts src/tests/BlockAccordion.svelte.test.ts`.
  Expected: the new tests FAIL (no spots, no pill).
- [ ] **Step 3: Build it.**
  - **The pill:** `<span class={['pub-pill', { on: published }]}>`, with the text "Draft" or
    "Published {formatLocalShortDate}".
    - Its look matches the version badges (`.vbadge`): 11px, weight 500, padding 3px 8px, radius 3px, nowrap. Its spot in
      the header (`.status`) takes `flex: none`.
    - Draft uses `--state-created-bg/fg`; `.on` uses `--state-published-bg/fg`.
  - **The button:** visible text "Publish" with `aria-label="Publish block {n}"`. Unpublish is unchanged. Each is
    one word, so it cannot shrink below its text in `.actions`.
  - **The row:** the pill sits right after the title, and the controls stay right-aligned. The title still
    wraps; the pill and the buttons never wrap or shrink.
  - **The old line goes:** the `.pub-strip` line, `.pub-state` and `.pub-dot` are removed.
  - **Focus:** the targets are unchanged (the header; Publish or Unpublish after a Cancel).
  - Run the svelte autofixer on the three components.
- [ ] **Step 4: Gate.**
  - Drop the `.pub-strip`, `.pub-state` and `.pub-dot` pins.
  - Pin `.pub-pill` and `.pub-pill.on` (values as in Step 3), and the header's two spots with a grep check
    (the status inside the toggle, the action right before the arrows).
  - Set `EXPECTED_CHECKS` to the new count.
- [ ] **Step 5: Full checks.** `npm test` exits 0 with no "×" or Unhandled lines; `npm run check` shows 0
  errors; `zsh scripts/visual-refresh-gate.sh` passes ALL.
- [ ] **Step 6: Look.** agent-browser screenshots of the BP pass editor at 1280 wide, with the question open
  and closed. Compare them with the design's sketch.
- [ ] **Step 7: Review and commit** as every task: Opus + Fable until both are clean, then Codex, then the
  owner's OK. Commit message: `feat(block-publishing): a block's state and Publish on its header row`.
  - Then resume Task 14's Safari pass on the new row: step 2 (keyboard publish) and step 3 (the New run
    version list). Delete the BP pass data, then commit Task 14.

### Task 16: No arrows when a row cannot move

Design: the addendum in `docs/superpowers/specs/2026-12-09-block-header-publish-design.md` (owner, 2026-12-09:
"Everywhere").

**Files:**
- Modify:
  - `frontend/src/components/editor/AccordionHeader.svelte`: `showArrows` also needs `canReorderUp || canReorderDown`;
  - `frontend/src/components/editor/ItemRow.svelte`: the arrows draw only when `canReorderUp || canReorderDown`.
- Test: `accordionHeader.svelte.test.ts`, `BlockAccordion.svelte.test.ts`, the ItemRow test.

- [ ] **Step 1: Write the failing tests.**
  - `accordionHeader`: "no arrows when the row can move neither way"; "one blocked direction keeps both arrows,
    the blocked one disabled with its reason".
  - `BlockAccordion`: "the only block shows no arrows" (replaces "arrows always render: boundary titles");
    "the only unpublished block, last, shows no arrows".
  - ItemRow: "the only item shows no arrows"; "a first item keeps both, up disabled 'Move up — already first'".
- [ ] **Step 2: Run them.** Expected: the new tests FAIL (arrows still drawn).
- [ ] **Step 2b: The focus net** (owner, after Codex round 3).
  - `stores/currentEditorVersion.svelte.ts`: `setTreeFocusNet(fn)` and `dropTreeFocusNet(fn)`.
  - Every stored tree goes through `storeTree`. It notes `document.activeElement`, then one macrotask later calls
    the net if that control is no longer connected (not when focus was on the body).
  - `VersionEditPage` registers the net and drops only its own net on destroy. With a window open the net aims
    at the top window's panel; otherwise at the last block or sequence header, then the course link.
  - In Chrome a focused button that turns disabled drops focus to the body, so a move's own arrow is not covered:
    the owner's move-race ruling stands.
  - Tests: the store tests (plain, held and quiet loads; a control that stays; the body; an unregistered net; a
    held load; drop-own) and five page tests (tab return, quiz close, 404 close, a still-focused arrow in jsdom,
    an open window).
- [ ] **Step 3: Build it.** Only the two conditions change.
- [ ] **Step 4: Full checks.** `npm test` exits 0 with no "×" or Unhandled lines; `npm run check` shows 0
  errors; the gate passes ALL, with any arrow pin updated.
- [ ] **Step 5: Review and commit:** Opus + Fable until both are clean, then Codex, then the owner's OK.
  Commit message: `feat(block-publishing): no arrows on a row that cannot move`.

## Self-review notes

- **Spec coverage:**
  - B1: Tasks 1 and 2.
  - B2: Task 3.
  - B3: Tasks 4 and 7 (races).
  - B4: Task 2.
  - B5: Tasks 6, 8 and 13.
  - B6: Tasks 5 and 7.
  - B7: Tasks 10–12.
  - B8: Tasks 1 and 8.
  - B9: Task 14.
  - Seeds: Task 9.
  - Every line of the spec's test list is in a task.
- **Type names are fixed here:** `block_mode`, `lock_block_for_students`, `publish_all`, `enroll_direct`,
  `blockPermissions`, `archiveNote`, `publishBlock`, `unpublishBlock`, `BlockPublishStrip`,
  `listRunVersions` and `reloadCourse`.

### Task 17: Focus stays on a moved row (owner, 2026-12-09)

**Spec:** `docs/superpowers/specs/2026-12-09-block-header-publish-design.md`, the addendum "focus stays on a moved row".

**Files:**
- Modify: `frontend/src/components/editor/AccordionHeader.svelte`, `frontend/src/components/editor/ItemRow.svelte`
  (arrow ids, `aria-disabled` while busy, presses ignored while busy).
- Modify: `frontend/src/lib/askInPlace.svelte.ts` (`watchMoveFocus`); create `frontend/src/lib/pressGuard.ts`;
  modify `frontend/src/components/ui/IconButton.svelte` (`onkeydown`).
- Modify: `frontend/src/pages/editor/VersionEditPage.svelte` (`reorderBlock`),
  `frontend/src/components/editor/BlockAccordion.svelte` (`reorderSeq`),
  `frontend/src/components/editor/SequenceAccordion.svelte` (`reorderItem`).
- Test: `accordionHeader.svelte.test.ts`, `ItemRow.svelte.test.ts`, `VersionEditPage.svelte.test.ts`.

**Interfaces:**
- Arrow ids: `${headerId}-up` / `${headerId}-down` (block `block-<id>-header-up`, sequence `seq-<id>-header-up`);
  item arrows `item-<id>-up` / `item-<id>-down`.
- `watchMoveFocus(pressed: string): { restore(other, last): Promise<void>; stop(): void }` (element ids), in
  `lib/askInPlace.svelte.ts`. Started when the pressed arrow holds focus; notes focus the person moves elsewhere.
  `restore` after a tick: the person's choice if the browser dropped it, else the first usable of pressed,
  other, last. Called in each handler's `finally` (`stop` when no longer on the version).
- `lib/pressGuard.ts` `pressGuard(busy)`: `start` on keydown (Space/Enter, not repeats) and mousedown notes busy;
  `run(fn)` acts only if not busy now and not busy when the press began. IconButton gains `onkeydown`.

- [ ] **Step 1: Failing tests.**
  - A busy header or item row: the arrows have `aria-disabled="true"`, are not natively disabled, and a
    press does not call `onMoveUp`. An arrow at the end stays natively disabled.
  - Page: a block, a sequence and an item moved with focus dropped to the body during the request end with
    focus on the pressed arrow; moved to the end of the list, focus is on the other arrow; focus moved
    elsewhere during the request stays there.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Then the full checks; Opus and Fable, then Codex; the owner's OK; commit
  `fix(editor): focus stays on a moved block, sequence or item`.

### Task 18: A file used only in a draft block (owner, 2026-12-09)

**Spec:** `docs/superpowers/specs/2026-12-09-block-header-publish-design.md`, the addendum "a file used only in a
draft block".

**Files:** Modify `frontend/src/components/runs/RunAssetsTab.svelte`; test `RunAssetsTab.svelte.test.ts`.

- [ ] **Step 1: Failing tests.** A file referenced only by a mini-project the tab does not list reads "Used, not
  listed here" with no uses button, counts under Referenced (not Orphan), and the Orphan and Referenced
  filters place it so. A file used by a listed and a hidden mini-project shows "1 use".
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement** (`hiddenUse(asset)`: mini-projects loaded, `is_referenced`, no listed users). Then
  the full checks; Opus and Fable, then Codex; the owner's OK; commit
  `fix(runs): a file used only in a draft block is not an orphan`.

