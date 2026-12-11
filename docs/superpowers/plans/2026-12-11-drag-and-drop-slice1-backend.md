# Drag and drop, slice 1 (backend) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The backend for the new `drag_and_drop` question type: storage, board writes, scoring, file links, publishing, the student side, and the course archive.

**Architecture:**
- A nullable JSON column `questions.board` holds the whole board.
- Pure logic lives in a new package `mathion/dnd/`:
  - `board.py`: shape, normalising and checks;
  - `write.py`: part writes and published-block rules;
  - `score.py`: scoring, the student view, the answer key and the publish check.
- A small `mathion/image_size.py` reads picture sizes.
- One DB-side helper module, `mathion/api/dnd_files.py`, keeps the background's file link and frame right at every place a board meets its file.

**Tech Stack:** Python ≥ 3.12, FastAPI 0.141, SQLAlchemy, Pydantic 2, Alembic, Postgres 17, pytest.

**Spec:** `docs/superpowers/specs/2026-12-11-drag-and-drop-design.md` (rev 7, approved). Section names below refer to it.

## Global Constraints

- **Dependencies:** no new Python packages. Pure code goes in `mathion/dnd/` and `mathion/image_size.py`.
- **Running tools:** always through `backend/.venv` (`.venv/bin/pytest`, `.venv/bin/alembic`), from `backend/`.
- **Data:** the colleague's export (`docs/samples/course.*.tar`, `.superpowers/sdd/2026-12-11-dnd-feasibility/`) is private. It never goes into tests, fixtures, commits or Codex. All test data is made up.
- **Codex reviews** run in a fresh `git archive` copy with the task's diff applied (as `.superpowers/sdd/2026-12-11-dnd-design/codex-design.sh` does), never in the repo root.
- **Review before commit:** each task's commit happens only after its review loop is clean. Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Code comments:** one short plain line.
- **Board shape** (spec, The board):
  - `{"frame": {"width", "height"}, "background": {"file", "description"} | null, "zones": [...], "items": [...], "one_per_zone", "show_labels", "show_borders"}`.
  - Zone: `{key, label, description, x, y, w, h}`.
  - Item: `{key, text, text_html, zones, right, right_html, wrong, wrong_html}`.
- **Keys:** `^z[a-z0-9]{8}$` for zones and `^i[a-z0-9]{8}$` for items. Every write carries every key. A key twice in one board is 422.
- **Geometry:** whole hundredths of a percent. Round, then clamp `x` and `y` to 0–9900, `w` to 100…(10000 − x) and `h` to 100…(10000 − y).
- **Limits:**
  - 30 zones and 40 items;
  - item text 1–500 characters, not blank (our call: options allow blank);
  - messages up to 1000;
  - labels up to 200;
  - zone descriptions up to 500;
  - picture description up to 1000.
- **New board:** frame 800 × 600, background null, no zones or items, `one_per_zone` false, `show_labels` and `show_borders` true.
- **Background file:** a png, jpg, jpeg or gif Asset of the version.
- **Scoring rule A:** a real item placed in one of its zones +1, a decoy placed −1, never below 0. The maximum is the number of real items.
- **Frame:** the server owns it and reads it from the picture's header. A zero size counts as unreadable.

## Review Focus

1. **An object answer sent for a choice, numeric or text question** must score 0 for it, never 500. Test in Task 9.
2. **Geometry of `NaN`, `Infinity`, `1e308` or negative numbers** in a board write must be 422 for NaN/Infinity, or be clamped, never 500. Test in Task 5.
3. **Blank item text** (spaces only) is refused, since it would make an invisible chip. Options allow it, so this is our call. Test in Task 2.
4. **Deleting a drag-and-drop question** frees its picture: the file is no longer "in use". Test in Task 7.
5. **A published question whose picture was force-deleted:** student content still loads (no 500), and a Save that does not change the background is refused with a 422 that names the missing picture. Test in Task 6.

---

### Task 1: Picture size reader

**Files:**
- Create: `backend/mathion/image_size.py`
- Test: `backend/tests/test_image_size.py`

**Interfaces:**
- Produces:
  - `image_size(data: bytes) -> tuple[int, int] | None`
  - `file_image_size(path: str) -> tuple[int, int] | None`

  Both return `(width, height)`, or `None` when the format is not PNG, GIF or JPEG, the header is damaged, or a side is 0.

- [ ] **Step 1: Write the failing tests**
  - `test_png_size`: a tiny PNG built in the test (signature + IHDR with 424 × 445) gives `(424, 445)`.
  - `test_gif_size`: `b"GIF89a" + (640).to_bytes(2,"little") + (278).to_bytes(2,"little") + …` gives `(640, 278)`.
  - `test_jpeg_size_after_large_app_segment`:
    - the file is SOI, an APP1 segment of 60 000 bytes, then SOF0 with height 451 and width 1656;
    - gives `(1656, 451)`;
    - also with SOF2 (progressive).
  - `test_unreadable_is_none`: `b""`, `b"not an image"`, a PNG cut inside IHDR, a JPEG with no SOF, and a GIF of width 0 all give `None`.
  - `test_file_image_size_reads_file`: writes the PNG to `tmp_path` and gives the same size. A missing path gives `None`.
- [ ] **Step 2:** Run `.venv/bin/pytest tests/test_image_size.py -q`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement both functions.**
  - PNG: IHDR width and height at bytes 16–24.
  - GIF: the logical screen size, little-endian at bytes 6–10.
  - JPEG: walk the segments from SOI and read height and width from the first SOF marker (C0–C3, C5–C7, C9–CB, CD–CF), skipping the others by their length.
  - `file_image_size` reads the file in chunks and seeks over JPEG segments, so a large file is never read whole.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(dnd): read picture sizes from png, gif and jpeg headers`.

### Task 2: The board: shape, normalising, checks

**Files:**
- Create: `backend/mathion/dnd/__init__.py` (empty), `backend/mathion/dnd/board.py`
- Test: `backend/tests/test_dnd_board.py`

**Interfaces:**
- Consumes: `mathion.markdown.render_option_text`.
- Produces (in `mathion/dnd/board.py`):
  - **Constants:** `MAX_ZONES = 30`, `MAX_ITEMS = 40`, `ZONE_KEY = re.compile(r"^z[a-z0-9]{8}$")`, `ITEM_KEY = re.compile(r"^i[a-z0-9]{8}$")`, `NEW_FRAME = {"width": 800, "height": 600}`, `IMAGE_EXTENSIONS = {"png", "jpg", "jpeg", "gif"}`.
  - **`class BoardError(ValueError)`:** its message is the 422 detail.
  - **`new_board() -> dict`**
  - **`normalise_zone(zone: dict) -> dict`:** geometry rounded and clamped. Raises `BoardError` for NaN or infinite values, and for non-numbers.
  - **`check_board(board: dict) -> None`:** shape, limits, key patterns, duplicate keys, and item `zones` that must name the board's zone keys without repeats. Raises `BoardError`.
  - **`render_board(board: dict) -> dict`:** a copy with `text_html`, `right_html` and `wrong_html` set by `render_option_text`.
  - **`without_html(board: dict) -> dict`:** a copy with every `_html` field removed.
  - **`real_items(board: dict) -> list[dict]`:** the items with non-empty `zones`.
  - **`frame_of(size: tuple[int, int] | None, fallback: dict) -> dict`:** the frame from a size, or `fallback` when the size is None.

- [ ] **Step 1: Write the failing tests**
  - `test_new_board`: equals the "New board" values in Global Constraints.
  - `test_normalise_zone_rounds_and_clamps`:
    - `{"x": 9950.6, "y": -3, "w": 400, "h": 50}` gives `x == 9900`, `y == 0`, `w == 100`, `h == 100`;
    - `{"x": 236.4, "y": 0, "w": 3420.5, "h": 2247}` gives `x == 236` and `w == 3420` (Python `round`, half to even).
  - `test_normalise_zone_refuses_nan_and_infinity`: `float("nan")`, `float("inf")` and `"12"` raise `BoardError`.
  - `test_check_board_limits`:
    - 31 zones raises, and so do 41 items;
    - item text `"   "`, `""`, or 501 characters raises;
    - a 1001-character message raises, and so does a 201-character label.
  - `test_check_board_keys`:
    - a zone key `"zABCDEFGH"` raises (upper case), and an item key starting with `z` raises;
    - the same key on two zones raises;
    - an item naming an unknown zone key raises with the exact message `"zone no longer exists"`;
    - an item naming one zone twice raises.
  - `test_render_board_sets_html`: text `"CH$_3$OH"` gets a non-empty `text_html` containing `<math`. An empty message gets `right_html == ""`.
  - `test_without_html_drops_html_only`
  - `test_real_items_skips_decoys`
- [ ] **Step 2:** Run `.venv/bin/pytest tests/test_dnd_board.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `check_board` validates with small Pydantic models (`extra="forbid"`). Geometry runs through `normalise_zone`.
  - `bool` is not accepted where a number is expected.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(dnd): board shape, limits, keys and geometry`.

### Task 3: Scoring, the student view, the answer key, the publish check

**Files:**
- Create: `backend/mathion/dnd/score.py`
- Test: `backend/tests/test_dnd_score.py`

**Interfaces:**
- Consumes: Task 2 (`real_items`).
- Produces:
  - **`score_board(board: dict, answer: object) -> tuple[int, int]`:** `(points, max)`. A malformed answer gives `(0, max)`.
  - **`student_board(board: dict, picture_url: str | None) -> dict`**, returning exactly:
    - `{"frame", "background": {"url", "description"} | None, "zones": [{"key", "number", "label", "description", "x", "y", "w", "h"}], "items": [{"key", "text_html"}], "one_per_zone", "show_labels", "show_borders"}`;
    - zones in board order, numbered from 1;
    - items sorted by key.
  - **`answer_key(board: dict) -> list[dict]`:** `[{"key", "zones", "right_html", "wrong_html"}]` in board order.
  - **`one_per_zone_solvable(board: dict) -> bool`:** every real item can get its own correct zone (bipartite matching).
  - **`publish_problem(board: dict, file_exists: bool) -> str | None`:** the first unmet rule as a sentence, or None.

- [ ] **Step 1: Write the failing tests** (board: 4 real items `i1…`–`i4…` on zones `z1…`–`z4…`, plus 1 decoy `i5…`):
  - `test_rule_a`:
    - all 4 right with the decoy out: `(4, 4)`;
    - 3 right and 1 wrong: `(3, 4)`;
    - 3 right, 1 wrong and the decoy placed: `(2, 4)`;
    - only the decoy placed: `(0, 4)`;
    - `{}`: `(0, 4)`.
  - `test_several_correct_zones`: an item with zones `[z1, z2]` placed on `z2` scores.
  - `test_malformed_answers_score_zero`:
    - a list, a string, or more entries than items;
    - an unknown item key, an unknown zone key, a non-string value;
    - two items in one zone with `one_per_zone` true.

    Each gives `(0, 4)`. Two items in one zone with `one_per_zone` false is not malformed.
  - `test_student_board_allowed_fields_only`:
    - `json.dumps(student_board(...))` contains no `"zones": [` inside items, no `right`, no `wrong`, and no `text"` source field;
    - items are sorted by key, and zone numbers are 1..n.
  - `test_one_per_zone_solvable`:
    - two items whose only zone is `z1`: False;
    - items `[z1]` and `[z1, z2]`: True;
    - decoys are ignored.
  - `test_publish_problem`:
    - no background, file missing, no zones, no real item, and unsolvable with `one_per_zone` each give a sentence;
    - a good board gives None;
    - the missing-file sentence names the file.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The matching is a simple augmenting-path search (at most 40 × 30).
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(dnd): rule A scoring, student board, answer key, publish rules`.

### Task 4: Column, model, creating a drag-and-drop question

**Files:**
- Create: `backend/alembic/versions/<new_id>_question_board.py`. Revises `d7f3a9c5e2b1`, adds `questions.board` as `sa.JSON()`, nullable, and drops it on downgrade.
- Modify: `backend/mathion/models.py` (`Question.board: Mapped[dict | None] = mapped_column(JSON, nullable=True)`)
- Modify: `backend/mathion/schemas.py`:
  - `QuestionCreate.type` adds `"drag_and_drop"`;
  - `QuestionResponse` gains `board: dict | None`.
- Modify: `backend/mathion/api/questions.py` (`create_question`)
- Test: `backend/tests/test_dnd_api.py`

**Interfaces:**
- Consumes: `new_board()` (Task 2).
- Produces:
  - a `drag_and_drop` question created through `POST /api/items/{id}/questions` with `{"text_md", "type": "drag_and_drop"}` has `board == new_board()`;
  - `QuestionResponse.board` is the stored board (author view);
  - `PATCH /api/questions/{id}` refuses a `board` field (it stays unknown to `QuestionUpdate`).

- [ ] **Step 1: Write the failing tests**
  - `test_create_dnd_question_has_new_board`: uses a `_make_quiz_via_api` helper copied from `tests/test_questions_api.py`.
  - `test_other_types_have_no_board`: a single-choice question gives `board is None`.
  - `test_migration_adds_board_column`: the `questions` table has a nullable `board` column. Follow `tests/test_migration_asset_references.py`.
- [ ] **Step 2:** Run `.venv/bin/pytest tests/test_dnd_api.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement.** Create the migration with `.venv/bin/alembic revision -m "question board"`, then edit it.
- [ ] **Step 4:** Run the tests, then `.venv/bin/alembic upgrade head` on the dev DB. Expected: PASS, and the upgrade succeeds.
- [ ] **Step 5: Commit** `feat(dnd): questions.board column and the new question type`.

### Task 5: Part writes, pure (before-check, merge, published rules)

**Files:**
- Create: `backend/mathion/dnd/write.py`
- Test: `backend/tests/test_dnd_write.py`

**Interfaces:**
- Consumes: Task 2 (`normalise_zone`, `check_board`, `without_html`).
- Produces:
  - **`BoardWrite`:** a Pydantic discriminated union on `part`:
    - `BackgroundWrite(part="background", before: Background | None, value: Background | None)`, where `Background` is `{file: str, description: str}`;
    - `SettingsWrite(part="settings", before: Settings, value: Settings)`, where `Settings` is `{one_per_zone, show_labels, show_borders}`;
    - `ZonesWrite(part="zones", before: list[Zone], value: list[Zone])`;
    - `ItemWrite(part="item", before: Item | None, value: Item)`, where `Item` comes without `_html` fields;
    - `DeleteItem(part="delete_item", key: str, before: Item)`;
    - `DeleteZone(part="delete_zone", key: str, before: Zone, decoys: list[str])`.
  - **`class Stale(Exception)`:** becomes the 409 "changed elsewhere".
  - **`apply_write(stored: dict, w: BoardWrite) -> dict | None`:**
    - returns the new board without `_html` fields;
    - returns `None` for the "same part already saved" no-op;
    - raises `Stale` or `BoardError`.
  - **`published_problem(old: dict, new: dict) -> str | None`:** a sentence when `new` adds, deletes or reorders zones or items, changes `one_per_zone`, or removes the background.

- [ ] **Step 1: Write the failing tests**
  - `test_same_part_is_noop`: sending the stored item again (with geometry such as `236.4` that normalises to the stored `236`) returns `None`.
  - `test_stale_part_refused`: the stored item differs from `before`, so `Stale`. This holds when `before` is the old text and stored has newer text.
  - `test_new_item_and_retry`:
    - `before=None` with a new key appends the item;
    - applying the same write again to the result returns `None`, so no second copy.
  - `test_zones_whole_list_compare`:
    - `before` lacks a zone that stored has: `Stale`;
    - matching `before` with one new keyed zone: appended last, stored order kept.
  - `test_delete_zone_strips_key_and_checks_decoys`:
    - deleting `z1` removes it from every item's `zones`;
    - when stored would make the decoy set `{i2}` but `decoys == []`: `Stale`;
    - a key already gone: `None`.
  - `test_delete_item_gone_is_noop`
  - `test_background_value_none_allowed_in_pure_layer`: the published rule is tested separately.
  - `test_geometry_nan_refused`: a zone with `x = float("nan")` raises `BoardError`, and `1e308` is clamped (Review Focus 2).
  - `test_published_problem`:
    - adding a zone, deleting an item, swapping two items, flipping `one_per_zone`, or setting the background to None each give a sentence;
    - changing a label, geometry, an item's zones or `show_labels` gives None.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - The comparisons use `without_html` and normalised geometry; `frame` is never compared.
  - The merge rules follow the spec's Saving section word for word:
    - Arrange merges by key;
    - unlisted stored zones stay;
    - new zones go last;
    - the list's own order is ignored.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(dnd): part writes with the before-check and published rules`.

### Task 6: The board write route

**Files:**
- Create: `backend/mathion/api/dnd_files.py`
- Modify: `backend/mathion/api/questions.py` (new route)
- Test: `backend/tests/test_dnd_api.py`

**Interfaces:**
- Consumes:
  - Task 1 (`file_image_size`);
  - Task 2 (`check_board`, `render_board`, `frame_of`, `IMAGE_EXTENSIONS`, `BoardError`);
  - Task 3 (`publish_problem`);
  - Task 5 (`BoardWrite`, `apply_write`, `Stale`, `published_problem`);
  - from the codebase: `lock_draft`, `_lock_question`, `check_base`, `read_base`, `_raise_item`, `block_mode`, `sync_asset_references`, `_asset_dir`.
- Produces:
  - **In `mathion/api/dnd_files.py`:**
    - `question_file_names(q: Question, version_id: int) -> set[str]`: names in `text_md` and `explanation_md` (`referenced_names`), plus `board.background.file`;
    - `sync_question_references(db, version_id: int, q: Question) -> None`: like `sync_asset_references` with owner `{"question_id": q.id}`, using `question_file_names`;
    - `asset_path(version_id: int, filename: str) -> str`;
    - `refresh_frame(db, version_id: int, q: Question) -> None`: when `q.board` has a background, reads its file's size and sets `frame` when readable, otherwise leaves it;
    - `picture_url(version_id: int, filename: str) -> str`: the same address `render_with_assets` writes for a file.
  - **Route `PATCH /api/questions/{question_id}/board`:**
    - body: `BoardWrite`;
    - needs `X-Mathion-Base` (400 "A board write needs the X-Mathion-Base header" without it);
    - answers 200 with `QuestionResponse` (the whole board), the no-op included;
    - 409 `CHANGED_ELSEWHERE` on `Stale`;
    - 412 from `check_base` as today;
    - 422 on `BoardError`;
    - 409 in archived versions;
    - 422 with the publish sentence in a published block.

- [ ] **Step 1: Write the failing tests**
  - `test_board_write_needs_stamp`: no header gives 400.
  - `test_add_zone_and_item`:
    - adds a zone and an item;
    - the response board has them, with `text_html` set;
    - a second identical write answers 200 with the same board.
  - `test_same_author_two_tabs_same_item_refused`: two writes with the same `before` and different text. The second gives 409, and the first's text stays.
  - `test_background_must_be_image_asset`:
    - a `.pdf` asset gives 422, and a name with no asset gives 422;
    - a PNG asset uploaded through `POST /api/versions/{id}/assets` sets `frame` to its size;
    - an unreadable `.png` (bytes `b"xx"`) gives 422 "this picture cannot be read".
  - `test_background_counts_as_in_use`: after setting the background, `GET` the version's assets shows that file with `is_referenced` true. Changing the question text keeps it true.
  - `test_published_rules`:
    - after `publish_all`, adding a zone gives 422 and a label change gives 200;
    - turning every item into a decoy gives 422;
    - removing the background gives 422.
  - `test_published_missing_picture_blocks_other_saves` (Review Focus 5):
    - force-delete the picture (`DELETE …?force=true`);
    - a label change gives 422 whose detail names the file;
    - setting a new picture gives 200;
    - student content still answers 200 (call the student content route of `tests/test_student_published_blocks.py`).
  - `test_two_parts_from_stale_tabs_both_kept`: tab A saves the settings and tab B saves an item, both with the stamp they loaded. Both answer 200, and the board has both changes.
  - `test_stale_arrange_keeps_zone_added_elsewhere`:
    - tab A adds zone `zB…` and an item on it;
    - tab B's Arrange, with the old zone list as `before`, gets 409;
    - `zB…` and the item's `zones` are unchanged.
  - `test_retried_new_item_exists_once`: the same new-item write sent twice gives one item.
  - `test_zone_delete_refused_when_decoys_changed`: another tab's write makes one more item depend only on the zone; the delete with the old `decoys` gets 409.
  - `test_item_naming_deleted_zone`: an item write naming a zone deleted meanwhile gets 422 `"zone no longer exists"`.
  - `test_draft_missing_picture_never_blocks_save`: in a draft block, force-delete the picture; a label change answers 200 and keeps the frame.
  - `test_archived_version_refused`
- [ ] **Step 2:** Run `.venv/bin/pytest tests/test_dnd_api.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement the route** in this order:
  1. `lock_draft`, then fresh reads.
  2. `require_course_admin`.
  3. `check_base(…, "item")`.
  4. Disabled or archived checks.
  5. `_lock_question`.
  6. `apply_write(q.board, w)`.
  7. The no-op returns the question.
  8. `check_board(new)`.
  9. If the background changed: require an image extension and an existing Asset, read `file_image_size`, refuse 422 when it is None, and set `frame`. Otherwise call `refresh_frame`, which keeps the frame when the file cannot be read.
  10. In a published block: `published_problem(old, new)`, then `publish_problem(new, file_exists)`, refusing 422 on either.
  11. `q.board = render_board(new)`.
  12. `sync_question_references`.
  13. `_raise_item` and `bump_content_updated_at`.
  14. Commit.
- [ ] **Step 4:** Run the tests and `tests/test_questions_api.py`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(dnd): board write route with merge, stamp and published rules`.

### Task 7: File links and frame at every other door

**Files:**
- Modify:
  - `backend/mathion/api/questions.py` (`create_question` and `update_question` use `sync_question_references`)
  - `backend/mathion/api/versions.py` (`_render_block`)
  - `backend/mathion/api/asset_refs.py` (`rebuild_version_references`)
  - `backend/mathion/api/assets.py` (upload)
  - `backend/mathion/api/version_clone.py` (`collect_referenced_filenames`, question copy)
- Test: `backend/tests/test_dnd_files.py`

**Interfaces:**
- Consumes: Task 6 (`question_file_names`, `sync_question_references`, `refresh_frame`); `render_board` (Task 2).
- Produces: no new names. The behaviour: a drag-and-drop question's picture stays linked and its frame stays right through every door.

- [ ] **Step 1: Write the failing tests**
  - Common setup: a draft quiz with a drag-and-drop question whose background is `pic.png` (200 × 100), set through the Task 6 route.
  - `test_picture_survives_text_edit`
  - `test_picture_survives_publish`: after `publish_all`, the student can `GET /assets/{vid}/pic.png` (200).
  - `test_picture_survives_other_upload`: uploading `other.pdf` keeps `pic.png` referenced.
  - `test_reupload_other_size_refreshes_frame`:
    - force-delete `pic.png`, then upload a 300 × 300 `pic.png`;
    - the board's frame is `{"width": 300, "height": 300}`;
    - the student content shows it.
  - `test_version_copy_keeps_board_and_link`:
    - duplicate the version;
    - the copy's question has the same keys and a frame read from its own file;
    - its `pic.png` is referenced.
  - `test_copy_preflight_counts_background`: with the picture's Asset row and file removed in the DB (a setup like `tests/test_version_clone.py`'s dangling test), duplicate answers 409, naming `pic.png`.
  - `test_deleting_question_frees_picture` (Review Focus 4): after `DELETE /api/questions/{id}`, the file is no longer referenced.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `_render_block`: for drag-and-drop questions, `q.board = render_board(without_html(q.board))`, then `refresh_frame`, then `sync_question_references`.
  - `rebuild_version_references`: add the background name for each question with a board.
  - Upload: after `os.replace` and before `db.commit()`, call `refresh_frame` for every drag-and-drop question of the version whose background is the uploaded name.
  - `collect_referenced_filenames`: add background names.
  - Clone:
    - copy `board` (keys kept);
    - `refresh_frame` after the files are copied;
    - `sync_question_references`.
- [ ] **Step 4:** Run the tests, plus `tests/test_version_clone.py`, `tests/test_assets_api.py` and `tests/test_block_publish.py`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(dnd): the background stays linked and framed at every door`.

### Task 8: Publish check

**Files:**
- Modify: `backend/mathion/api/versions.py` (the quiz checks beside `numeric_answer` and `text_answer`)
- Test: `backend/tests/test_dnd_files.py` (publish part) or `backend/tests/test_dnd_api.py`

**Interfaces:**
- Consumes: Task 3 (`publish_problem`).

- [ ] **Step 1: Write the failing tests:** `test_publish_needs_picture_zone_real_item`.
  - Each of these gives 409 with the sentence:
    - no background;
    - background named but its Asset gone;
    - no zones;
    - all decoys;
    - `one_per_zone` unsolvable.
  - A good board publishes.
- [ ] **Step 2:** Run the test. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `elif q.type == "drag_and_drop"`: check whether an Asset row exists for the background name, then raise 409 with `publish_problem(...)`.
  - The detail starts with the question's first 50 characters, as the other checks do.
- [ ] **Step 4:** Run the tests and `tests/test_block_publish.py`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(dnd): publish check for drag-and-drop questions`.

### Task 9: The student side: content, submit, reveal, preview, dashboard

**Files:**
- Modify:
  - `backend/mathion/quiz.py` (`evaluate_question` gains `board: dict | None = None`)
  - `backend/mathion/schemas.py`:
    - `QuizSubmitRequest.answers: dict[str, list[int] | str | dict[str, str]]`;
    - `QuestionReveal.student_answer: list[int] | str | dict[str, str] | None`;
    - `QuestionReveal.board_key: list[dict] | None = None`.
  - `backend/mathion/api/content.py` (`_serialize_item`)
  - `backend/mathion/api/quiz.py`, `backend/mathion/api/preview.py`, `backend/mathion/api/dashboard.py`
- Test: `backend/tests/test_dnd_student.py`

**Interfaces:**
- Consumes: Task 3 (`score_board`, `student_board`, `answer_key`); Task 6 (`picture_url`).
- Produces:
  - Student content question: `{"id", "text_html", "type": "drag_and_drop", "order", "options": [], "board": student_board(...)}`.
  - Reveal question: `board_key = answer_key(board)` for drag-and-drop questions, None otherwise.
  - `evaluate_question("drag_and_drop", answer, …, board=b) == score_board(b, answer)`.

- [ ] **Step 1: Write the failing tests**
  - Setup: a published quiz with one drag-and-drop question (4 real items + 1 decoy) and one numeric question; a student via the `student_client_for` fixture.
  - `test_student_content_has_no_key`: the content JSON has `board`, and no `right`, `wrong` or item `zones`.
  - `test_submit_scores_rule_a`: 3 right and the decoy placed, plus the numeric answer right, gives `score_correct == 3` and `score_total == 5`.
  - `test_object_answer_to_choice_question_scores_zero` (Review Focus 1): `{"x": "y"}` sent for the numeric question scores 0 with status 200, not 500.
  - `test_non_string_value_is_422`: `{"i…": 3}` gives 422.
  - `test_reveal_has_board_key_after_last_attempt`:
    - before the last attempt, 403;
    - after it, `board_key` lists every item's zones and messages;
    - `student_answer` is the object.
  - `test_preview_check_and_reveal`: the preview check scores the same, and the preview reveal has `board_key` with `student_answer` None.
  - `test_dashboard_max_counts_real_items`: the sequence maximum is 5 (4 real items + the numeric question). Use the route that `tests/test_dashboard_progress.py` reads.
- [ ] **Step 2:** Run `.venv/bin/pytest tests/test_dnd_student.py -q`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `evaluate_question` returns `(0, 1)` at the start of the numeric and text branches when the answer is a dict. The choice branches already refuse non-lists.
  - The dashboard `case` adds a branch for `drag_and_drop`: count the items whose `zones` array is not empty, using `json_array_elements(Question.board['items'])` in a scalar subquery.
- [ ] **Step 4:** Run the tests, plus `tests/test_quiz_api.py`, `tests/test_preview_quiz.py`, `tests/test_dashboard_progress.py` and `tests/test_student_published_blocks.py`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(dnd): student content, rule A scoring, reveal, preview and dashboard`.

### Task 10: Course archive format 3

**Files:**
- Modify:
  - `backend/mathion/archive/format.py`: `FORMAT = 3`; `ArchiveQuestion.board: ArchiveBoard | None = None`, where `ArchiveBoard` is the board without `_html` fields and with `frame`.
  - `backend/mathion/archive/export.py` (`_question`)
  - `backend/mathion/archive/importing.py`:
    - `QUESTION_TYPES`;
    - the question checks;
    - `_linked`;
    - the question build.
- Test: `backend/tests/test_dnd_archive.py`

**Interfaces:**
- Consumes:
  - Task 2 (`check_board`, `render_board`, `without_html`, `IMAGE_EXTENSIONS`);
  - Task 6 (`refresh_frame`, `sync_question_references`).

- [ ] **Step 1: Write the failing tests**
  - `test_round_trip_equal_board`: a version with drag-and-drop questions covering:
    - decoys;
    - an item with two zones;
    - overlapping zones;
    - `one_per_zone` true and false;
    - no picture, with a frame of 640 × 278;
    - a picture replaced by another size before download;
    - a `.png` whose bytes are not a PNG, with its frame kept.

    Download, then upload into a new course, following `tests/test_archive_roundtrip.py`. Every board equals the source by `without_html`.
  - `test_check_refuses_bad_board`. Each of these gives a reason at its location:
    - `board` on a numeric question;
    - a drag-and-drop question without `board`;
    - options on a drag-and-drop question;
    - a bad key;
    - a background not in the archive;
    - a background `.pdf`;
    - a frame `{"width": 0, "height": 5}`.
  - `test_format_2_archive_still_uploads`: an existing format-2 fixture has no `board` and passes.
  - `test_download_of_untouched_new_question_passes`: a new, empty drag-and-drop question downloads.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `check_archive` runs `check_board` (nothing stricter, plus the background-in-archive, image-type and positive-frame checks).
  - The build sets `board = render_board(...)`, then `refresh_frame`, then `sync_question_references`.
  - `_linked` adds background names.
  - Update `tests/test_archive_golden.py` expectations for format 3 if it pins the number.
- [ ] **Step 4:** Run the tests and every `tests/test_archive_*.py`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(dnd): course archive format 3 carries drag-and-drop boards`.

### Slice gate

- [ ] Run the full backend suite: `.venv/bin/pytest -q` from `backend/`. Expected: all pass, no errors.
- [ ] Run the whole-branch review (Opus + Fable, then Codex in a clean copy). Then merge slice 1 into `main` locally (no push, no release; spec "Slices").
