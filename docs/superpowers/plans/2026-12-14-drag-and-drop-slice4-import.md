# Drag and drop, slice 4: Open edX import — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Open edX import turns each `drag-and-drop-v2` component into a quiz item with one drag-and-drop question, instead of skipping it.

**Architecture:** The browser reads each picture's size and rotation from its header while reading the export and sends them on the static file entries. A new pure converter module, `olx/dnd.py`, maps one component to a `PlanQuestion` that carries a finished board. At build, the server reads the same facts from the draft's files, not from the browser. Apply then writes the board, refreshes its frame and links its picture.

**Tech Stack:** FastAPI + SQLAlchemy (Postgres), pydantic, Python's `xml.etree`. On the frontend: Svelte 5 / TypeScript and vitest.

**Spec:** `docs/superpowers/specs/2026-12-11-drag-and-drop-design.md`, sections "OLX import", "The board" and "The background picture's file link".

## Global Constraints

- No new Python or JavaScript packages. Svelte 5 only.
- **The colleague's export stays private.** `docs/samples/course.zt7eenbz.tar` and `.superpowers/sdd/2026-12-11-dnd-feasibility/` never go into git, test fixtures, Codex or any outside service. All test data is made up.
- Codex runs only in a clean `git archive` copy, after the privacy check.
- Code comments are one short plain line.
- Report lines are plain sentences, in the style of the existing ones in `olx/quiz.py` and `olx/convert.py`.
- Board limits come from `mathion/dnd/board.py`:
  - at most 30 zones (`MAX_ZONES`) and 40 items (`MAX_ITEMS`);
  - item text up to 500 characters;
  - messages up to 1000;
  - zone labels up to 200;
  - zone descriptions up to 500;
  - the picture description up to 1000.
- Geometry is whole hundredths of a percent, 0–10000, normalised by `normalise_zone`.
- Keys match `z[a-z0-9]{8}` (zones) and `i[a-z0-9]{8}` (items), and are made at random.
- Always invoke backend tools through `backend/.venv`: `cd backend && .venv/bin/pytest …`.
- Run frontend tests with `cd frontend && npm test -- --run …`. Bare `npx vitest` breaks `datetime.test.ts`.
- **Per-task loop** (owner's rules):
  1. Write the test and watch it fail (TDD).
  2. Review the uncommitted diff with Opus + Fable; Codex only once both are clean.
  3. Fix every Critical and Important finding, and re-review after every fix.
  4. Get the owner's OK, then commit.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. The branch `feat/dnd-import` stays local; never push it.
- Never commit `favicon.svg` or `logo.png` (untracked, in the repo root).

### Calls the spec leaves open (mine)

1. **An item with neither text nor picture description:** skip the whole component, with a report line. The board needs item text, and the spec never makes a silent decoy.
2. **Duplicate entries in an item's `zones`:** keep each one once. The board refuses duplicates.
3. **A board that `check_board` refuses:** skip that component, with the refusal in its report line. One bad exercise never blocks the import.
4. **A missing picture and no zones:** the frame is 800 × 600 (`NEW_FRAME`).
5. **Numbers:** a zone number is an int, a finite float, or a string matching `[ \t\n\r]*[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)[ \t\n\r]*` (ASCII only, so `float()` always reads it). Anything else, including `true`, `"inf"`, `"1e3"`, non-ASCII digits and other spaces, is unreadable. Ints beyond 2⁶³ read as ±1e18, and hundredths are capped at ±1e9 before rounding.
6. **Older `zone` references:** the older item `zone` names a zone title. A title that matches no zone, or several zones, cannot be resolved.
7. **Wrong JSON types** (`zones` not a list, an item not an object, a text not a string) skip the component as "its data could not be read".

## Review Focus

1. **Zone numbers in odd forms:** strings with spaces, decimals, `NaN`/`inf` text, booleans, or huge values. The exercise either imports with clamped zones or is skipped with a line; the check never gives a 500.
   - *Test:* Task 3, `test_unreadable_numbers_skip`, parametrised.
2. **Odd JSON shapes inside valid `data`:** `zones` as an object, an item as a string, `feedback: null`, `zones: [1]`. The exercise is skipped with a line, and the rest of the course imports.
   - *Tests:* Task 3, `test_wrong_shapes_skip`; Task 5, `test_skipped_exercise_does_not_stop_the_unit`.
3. **Background address forms:**
   - `/static/x.png`, the `asset-v1:…+type@asset+block@x.png` key, a space written as `_`, a `?v=2` query: all resolve to the uploaded file;
   - a full address on another site counts as a missing picture.
   - *Test:* Task 3, `test_background_address_forms`.
4. **A picture that changed between check and build:**
   - unreadable in the draft: the exercise imports without its picture;
   - not in the draft at all: the build is refused (409).
   - *Tests:* Task 5, `test_unreadable_draft_picture_imports_without_background` and `test_build_refused_when_background_not_in_draft`.
5. **A unit mixing exercises with problems and pages:** items keep the unit's order and the usual title rules, and the attempts difference is reported as for problems.
   - *Test:* Task 5, `test_unit_order_titles_and_attempts`.

---

### Task 1: One picture reader, mirrored in the browser, tested on one set

**Files:**
- Modify: `backend/mathion/image_size.py`
- Create: `backend/tests/fixtures/pictures/make_pictures.py`, plus the files it writes and `expected.json` (all committed)
- Create: `backend/tests/test_picture_set.py`
- Create: `frontend/src/lib/imageSize.ts`
- Create: `frontend/src/tests/imageSize.test.ts`

**Interfaces:**
- Produces (backend):
  - `class Picture(NamedTuple): width: int; height: int; rotated: bool`
  - `picture_info(data: bytes) -> Picture | None`
  - `file_picture_info(path: str) -> Picture | None`
  - `image_size` and `file_image_size` keep their signatures and results.
- Produces (frontend):
  - `export type Picture = { width: number; height: number; rotated: boolean }`
  - `export function pictureInfo(bytes: Uint8Array): Picture | null`

- [ ] **Step 1: Write the shared set.**
  - `make_pictures.py` writes the files and `expected.json`, which maps a file name to `[width, height, rotated]` or `null`. It must be deterministic; reuse `_png`, `_gif` and `_jpeg` from `tests/test_image_size.py`, and add a JPEG builder with an APP1 `Exif\0\0` segment.
  - Run it with `cd backend && PYTHONPATH=. .venv/bin/python tests/fixtures/pictures/make_pictures.py`.
  - The set (first 16; review grew it to 59 — `make_pictures.py` is the full list):

    | File | Expected |
    |---|---|
    | `plain.png` | `[424, 445, false]` |
    | `plain.gif` | `[640, 278, false]` |
    | `baseline.jpg` | `[1656, 451, false]` |
    | `progressive.jpg` (SOF C2) | `[300, 200, false]` |
    | `exif-1.jpg` | `[300, 200, false]` |
    | `exif-6-mm.jpg` (big-endian TIFF, orientation 6) | `[1656, 451, true]` |
    | `exif-3-ii.jpg` (little-endian, orientation 3) | `[300, 200, true]` |
    | `exif-cut.jpg` (Exif header, TIFF cut short) | `[300, 200, false]` |
    | `big-app.jpg` (a 60 000-byte APP2 and an APP1 before the frame) | `[300, 200, false]` |
    | `fill-bytes.jpg` (`FF FF FF C0`) | `[300, 200, false]` |
    | `bad-crc.png` | `null` |
    | `huge-side.png` (width 2³¹) | `null` |
    | `cut.jpg` (ends inside the frame segment) | `null` |
    | `no-frame.jpg` (DHT then EOI) | `null` |
    | `zero-width.gif` | `null` |
    | `text.png` (the bytes `hello`) | `null` |

- [ ] **Step 2: Write the failing tests.**

  ```python
  # backend/tests/test_picture_set.py
  SET = Path(__file__).parent / "fixtures" / "pictures"

  def test_server_reader_matches_the_shared_set():
      expected = json.loads((SET / "expected.json").read_text("utf-8"))
      assert len(expected) == 59
      for name, want in expected.items():
          got = picture_info((SET / name).read_bytes())
          assert (None if got is None else [got.width, got.height, got.rotated]) == want, name

  def test_file_reader_and_old_pair_agree():
      assert file_picture_info(str(SET / "exif-6-mm.jpg")) == Picture(1656, 451, True)
      assert file_image_size(str(SET / "exif-6-mm.jpg")) == (1656, 451)
      assert file_picture_info(str(SET / "missing.png")) is None
  ```

  ```ts
  // frontend/src/tests/imageSize.test.ts: reads ../backend/tests/fixtures/pictures with node:fs, as olxGolden.test.ts does
  it('browser reader matches the shared set', () => {
    for (const [name, want] of Object.entries(expected)) {
      const got = pictureInfo(new Uint8Array(fs().readFileSync(`${SET}/${name}`)));
      expect(got === null ? null : [got.width, got.height, got.rotated], name).toEqual(want);
    }
  });
  it('reads nothing from no bytes', () => expect(pictureInfo(new Uint8Array())).toBeNull());
  ```

- [ ] **Step 3: Run them to watch them fail.**
  - Run: `cd backend && .venv/bin/pytest tests/test_picture_set.py -q` and `cd frontend && npm test -- --run src/tests/imageSize.test.ts`.
  - Expected: both FAIL, because the names cannot be imported.

- [ ] **Step 4: Implement.**
  - The JPEG walk reads only the first APP1 segment that starts with `Exif\0\0` before the frame, at most 1 KB of it. Inside it, read the TIFF byte order (`II`/`MM`), require magic 42, read IFD0, and take the first tag `0x0112` of type SHORT with count 1 (other `0x0112` entries are skipped).
  - `rotated` is true for values 2–8.
  - Malformed Exif data never makes the picture unreadable: it means `rotated = false`.
  - `imageSize.ts` mirrors `image_size.py` step for step:
    - the same SOF set and bare markers;
    - the 1000-step cap;
    - the PNG CRC check (import `crc32` from `lib/pngCheck.ts`);
    - the side cap.

- [ ] **Step 5: Run both tests, plus `tests/test_image_size.py`.**
  - Expected: PASS.

- [ ] **Step 6: Commit, after the review loop and the owner's OK.**
  - Message: `feat(dnd): picture size and rotation, read alike in browser and server`

---

### Task 2: Static entries carry their picture

**Files:**
- Modify: `backend/mathion/olx/bundle.py` (`StaticEntry`)
- Modify: `frontend/src/lib/olx/types.ts`, `frontend/src/lib/olx/readExport.ts`
- Test: `frontend/src/tests/olxReadExport.test.ts`, `backend/tests/test_olx_routes.py`
- Golden: `frontend/src/tests/fixtures/olx-golden/body.json` (regenerated)

**Interfaces:**
- Consumes: `Picture` and `pictureInfo` (Task 1).
- Produces:
  - backend: `class PictureEntry(BaseModel)`, with `extra="forbid"`:
    - `width: int = Field(gt=0, le=2**31 - 1)`;
    - `height`: the same;
    - `rotated: bool`.
  - backend: `StaticEntry.picture: PictureEntry | None = None`.
  - frontend: `StaticEntry = { path: string; size: number; skipped: Skipped; picture: Picture | null }`. The reader always sends `picture`.

- [ ] **Step 1: Write the failing tests.**
  - In `olxReadExport.test.ts`, the pictures are the Task 1 set bytes, put into the tar:
    - `'a picture in static carries its size'`: `static/map.png` (`plain.png`) gives `picture` equal to `{ width: 424, height: 445, rotated: false }`;
    - `'a rotated jpeg says so'`: `static/turned.jpg` (`exif-6-mm.jpg`) gives `picture.rotated` true;
    - `'other files and unreadable pictures carry null'`: `static/notes.pdf`, `static/bad.png` (`text.png`) and a skipped oversize `static/big.png` all give `picture: null`.
  - In `test_olx_routes.py`:
    - `test_static_picture_must_be_positive`: `/check` with `{"path": "a.png", "size": 3, "picture": {"width": 0, "height": 5, "rotated": False}}` returns 422;
    - `test_static_picture_is_optional`: the same entry without `picture` returns 200.

- [ ] **Step 2: Run them to watch them fail.**
  - Run: `cd frontend && npm test -- --run src/tests/olxReadExport.test.ts` and `cd backend && .venv/bin/pytest tests/test_olx_routes.py -q -k static_picture`.
  - Expected: FAIL.

- [ ] **Step 3: Implement.**
  - In `addStatic`, after the empty check, call `pictureInfo` on the joined chunks of every kept file whose extension is png, jpg, jpeg or gif. The bytes are already in memory, and the per-file limit caps them.

- [ ] **Step 4: Regenerate the golden body.**
  - Run `GOLDEN_UPDATE=1 npm test -- --run src/tests/olxGolden.test.ts`, then the golden pytest the same way.
  - Then run both again without `GOLDEN_UPDATE`. Expected: PASS.
  - Check the diff by hand: only `"picture": null` was added for `notes.pdf`.

- [ ] **Step 5: Commit, after the review loop and the owner's OK.**
  - Message: `feat(dnd): the export reader sends picture sizes`

---

### Task 3: Converter — zones, items, background and the skip rules

**Files:**
- Create: `backend/mathion/olx/dnd.py`
- Modify: `backend/mathion/olx/quiz.py`:
  - `PlanQuestion.type` gains `"drag_and_drop"`; add the field `board: dict | None = None`;
  - move `_Quiz.text` into the module function `option_text(source: str, report: Report, where: str) -> str`, which `_Quiz.text` calls.
- Modify: `backend/mathion/dnd/board.py`: add `new_key`.
- Create: `backend/tests/test_olx_dnd.py`

**Interfaces:**
- Consumes: `Picture` (Task 1); `LinkTargets` and `classify_link` (`olx/links.py`); `text_only` and `parse_html`; `normalise_zone`, `check_board`, `NEW_FRAME`, `IMAGE_EXTENSIONS`, `MAX_ZONES` and `MAX_ITEMS` (`dnd/board.py`).
- Produces:
  - `new_key(prefix: Literal["z", "i"], taken: set[str]) -> str`, which adds its key to `taken`;
  - `convert_board(node: ET.Element, targets: LinkTargets, pictures: Mapping[str, Picture | None], report: Report, where: str) -> PlanQuestion | None`. It returns a `drag_and_drop` question whose `board` has passed `check_board` (no `_html` fields), or `None` after a "skipped" line;
  - `pictures` maps upload target names to their picture. A target missing from the map means "not in the draft" (Task 5).

**Rules this task implements** (from the spec's table; every skip is one line, `skipped`):
- **The skip line** reads `f"{The} was not imported: {reason}; add it by hand"`:
  - `The` is `The drag-and-drop exercise “{display_name}”`, or `This drag-and-drop exercise` when the name is empty;
  - the reasons are:
    - `it has no data, so Open edX showed its built-in demo`;
    - `its data could not be read`;
    - `two zones have the same id`;
    - `a zone's position or size could not be read`;
    - `an item names a zone that does not exist`;
    - `it has more than 30 zones`;
    - `it has more than 40 items`;
    - `it could not be converted ({BoardError text})`.
- **Zone ids:** a zone's id is its `uid` when that is a non-empty string, otherwise its `title`.
- **Item zones:**
  - `zones` (a list, not null) wins;
  - otherwise the older `zone`: absent or exactly `"none"` makes a decoy, any other text is a title, and null or any non-text value skips the exercise (`its data could not be read`);
  - an empty `zones` list makes a decoy.
- **Geometry:**
  - each edge is rounded on its own: left `round(x * 10000 / W)`, right `round((x + w) * 10000 / W)`, and top and bottom likewise with H; the size is right − left (bottom − top), so zones that touch in pixels still touch;
  - then `normalise_zone` runs;
  - when `normalise_zone` moved a zone's start or cut its end short (in hundredths), add one `changed` line per exercise: `"Zone 2 reached past the picture's edge and was moved inside it; check its position"`. With several zones: `"Zones 2, 5 reached past the picture's edge and were moved inside it; check their positions"`. A small, zero or negative size that only grows to 1 % gets no line.
- **Background:**
  - `classify_link(targetImg, targets, image=True)` decides the address. Its `blocked` flag and `note` are ignored here: a too-big picture is a missing picture, not a blocker, and the line is worded for exercises;
  - kind `asset` with a png/jpg/jpeg/gif target that is in `pictures` with a value: the background is that target and the frame is that size;
  - target not in `pictures` at all: the background is kept and the frame is the zones' extent (Task 5's apply refuses the build);
  - every other case is a **missing picture**: `background: null`, and the frame is the zones' outer pixel extent, rounded up and at least 1 × 1 (at most 2³¹ − 1), or `NEW_FRAME` without zones.
- **The missing-picture line** is one `changed` line: `f"{The} was imported without its background picture ({why}); add a PNG, JPEG or GIF picture in the editor and check the zone positions. Publishing asks for a picture"`. `why` is one of:
  - `it has none`;
  - `it is on another website: {url}`;
  - `“{path}” is not in the export`;
  - `“{path}” was not uploaded`;
  - `“{target}” is not a PNG, JPEG or GIF picture`;
  - `“{target}” could not be read as a picture`.
- **Settings:**
  - `max_items_per_zone` `"1"`/`1` gives `one_per_zone: true`;
  - null, 0, absent or unreadable gives false;
  - a value above 1 gives false with the `changed` line `f"It allowed {n} items per zone; Mathion allows one or any number, so it now allows any number"`;
  - `displayLabels` and `displayBorders` default to false.
- **Item text in this task:** `option_text(text_only(parse_html(displayName)), …)`. Task 4 adds scripts and item pictures.
- **Plain texts** (zone label and description, item text, picture description): after `text_only`, controls, DEL, direction overrides and lone surrogates are removed (also when written as HTML character references); line breaks and tabs are spaces.

- [ ] **Step 1: Write the failing tests.**
  - Helpers in `test_olx_dnd.py`:
    - `_node(data: dict | str | None, **attrs)` builds `<drag-and-drop-v2 display_name="Map" …>` with `data` serialised by `json.dumps`;
    - `_targets()` gives `LinkTargets({"map.png": "map.png", "my map.png": "my_map.png", "notes.pdf": "notes.pdf"}, {"big.png": "size"})`;
    - `PICS = {"map.png": Picture(400, 200, False), "my_map.png": Picture(400, 200, False), "notes.pdf": None}`.

  ```python
  def test_zone_pixels_become_hundredths_of_the_picture():
      q = _convert(zones=[_zone("a", 40, 20, 100, 50)], items=[_item("A", ["a"])])
      assert q.type == "drag_and_drop"
      assert q.board["frame"] == {"width": 400, "height": 200}
      assert q.board["background"] == {"file": "map.png", "description": ""}
      z = q.board["zones"][0]
      assert (z["x"], z["y"], z["w"], z["h"]) == (1000, 1000, 2500, 2500)
      assert ZONE_KEY.fullmatch(z["key"]) and q.board["items"][0]["zones"] == [z["key"]]
      assert check_board(q.board) == q.board
  ```

  - The rest of the tests and their assertions:

    | Test | Assertion |
    |---|---|
    | `test_numbers_may_be_strings` | x `"40"`, width `" 100.4 "` give x 1000, w 2510 |
    | `test_zone_past_the_edge_is_clamped_and_reported` | x 380 + width 100 gives x 9500, w 500; x −10 gives x 0; the line is the singular one above |
    | `test_unreadable_numbers_skip`, parametrised | `"abc"`, `"inf"`, `"nan"`, `"1e3"`, `True` and `None` each return `None`, with the reason `a zone's position or size could not be read` |
    | `test_duplicate_uid_skips`, `test_older_duplicate_titles_skip` | the reason `two zones have the same id` |
    | `test_unresolvable_reference_skips` | `zones: ["nope"]`, or an older `zone` title matching two zones, gives `an item names a zone that does not exist` |
    | `test_older_zone_title_resolves` | for zones without `uid`, `zone: "Lake"` gives the Lake zone's new key |
    | `test_older_none_and_empty_zones_are_decoys` | `zone: "none"`, `zones: []` and neither field all give an item with `zones == []` |
    | `test_older_null_zone_skips` | `zone: null` gives `its data could not be read` |
    | `test_zones_wins_over_zone` | `zones` is used |
    | `test_null_zones_falls_back_to_zone` | `zone` is used |
    | `test_duplicate_item_zone_kept_once` | the zone appears once in the item |
    | `test_limits` | 30 zones and 40 items convert; 31 zones and 41 items skip with their reasons |
    | `test_max_items_per_zone`, parametrised | `"1"` → True; `"null"`, `"0"`, absent and `"x"` → False; `"3"` → False plus the line |
    | `test_display_flags` | absent → `show_labels` and `show_borders` False; true → True |
    | `test_background_address_forms`, parametrised | `/static/map.png`, `/asset-v1:org+c+r+type@asset+block@map.png`, `/static/map.png?v=2` and `/static/my map.png` (→ `my_map.png`) all resolve |
    | `test_missing_picture`, parametrised over the six `why` cases | `background is None`, and the line contains its `why` |
    | `test_missing_picture_frame_is_zone_extent` | zones (10, 10, 100, 50) and (200, 40, 90, 60) give frame `{"width": 290, "height": 100}` and the second zone's x `round(200 * 10000 / 290)` |
    | `test_missing_picture_without_zones` | the frame is `{"width": 800, "height": 600}` |
    | `test_target_not_in_draft_keeps_background` | with `pictures={}`, the background is `map.png` and the frame is the zones' extent |
    | `test_absent_data_skips` | its reason |
    | `test_bad_json_skips` | `data="{"` gives `its data could not be read` |
    | `test_wrong_shapes_skip`, parametrised | `zones={}`, `items=["x"]`, `zones=[1]`, an item with `zones: [1]`, and a zone title `5` each give `its data could not be read` |
    | `test_new_keys_are_unique` | 30 zones and 40 items give 70 distinct keys matching `ZONE_KEY` / `ITEM_KEY` |

- [ ] **Step 2: Run them to watch them fail.**
  - Run: `cd backend && .venv/bin/pytest tests/test_olx_dnd.py -q`.
  - Expected: FAIL, because `mathion.olx.dnd` cannot be imported.

- [ ] **Step 3: Implement `convert_board` and `new_key`.**
  - Zone labels and descriptions here are `text_only` plain text, without cutting; Task 4 adds the limits and their line.

- [ ] **Step 4: Run the test file and `tests/test_olx_quiz.py`.**
  - Expected: PASS. `option_text` has moved without changing behaviour.

- [ ] **Step 5: Commit, after the review loop and the owner's OK.**
  - Message: `feat(dnd): convert drag-and-drop-v2 zones, items and pictures`

---

### Task 4: Converter — texts, messages, item pictures and the once-per-import lines

**Files:**
- Modify: `backend/mathion/olx/dnd.py`
- Modify: `backend/mathion/olx/html_md.py`: move the body rules of `script()` into the module function `script_math(text: str, sup: bool) -> str | None`. It returns `"^{…}"`/`"_{…}"`, or `None` for "keep as plain text"; `script()` calls it. Also `script_kept_line(text, sup)`, the "kept as plain text" line.
- Modify: `backend/mathion/olx/report.py`: `Report.merge(other)` adds another report's lines and blockers, and sums its once-counts.
- Modify: `backend/mathion/olx/quiz.py`: `option_segments(segs, report, where)`, the body of `option_text`.
- Modify: `backend/mathion/dnd/board.py`: the blank-text rule becomes public as `blank_text`.
- Test: `backend/tests/test_olx_dnd.py`

**Interfaces:**
- Consumes: `convert_board` (Task 3), `option_segments` (from `option_text`, Task 3), `html_to_markdown`, `split_math`, `normalize_segments`, `formula_errors`, `render_segments(…, choice=True)`, `one_per_zone_solvable` (`dnd/score.py`).
- Produces:
  - `DEFAULT_FINISH = "Good work! You have completed this drag and drop problem."`
  - `NO_TEXT = "Place the items on the picture."`
  - `item_text(html: str, report: Report, where: str) -> str`: the choice-text converter, except that `<sub>`/`<sup>` become math segments through `script_math`.

**Rules:**
- **Question text:** `question_text` (attribute, HTML) goes through `html_to_markdown`; when empty, use `NO_TEXT`.
- **Explanation:** `data.explanation` (HTML), then `data.feedback.finish` (HTML), each through `html_to_markdown`, joined with a blank line.
  - Both first lose the characters an XML page cannot hold (NUL and other controls except tab and line breaks, lone surrogate halves, U+FFFE/U+FFFF), since JSON strings can carry them.
  - `finish` is dropped when its `text_only` equals `DEFAULT_FINISH`.
  - Any other non-empty `finish` adds the `changed` line `"Its finish message was added to the explanation"`.
- **Item text and messages:**
  - `displayName` goes through `item_text`, and `feedback.correct` / `.incorrect` through `item_text`, into `right` and `wrong`;
  - item text over 500 characters skips with `an item text is longer than 500 characters`;
  - a message over 1000 skips with `an item message is longer than 1000 characters`.
- **Item picture:**
  - when `imageURL` is non-empty, the picture is dropped;
  - the text is `item_text(imageDescription)`, which Open edX showed as the picture's alt text, or else the converted `displayName` (owner, 2026-12-15);
  - "empty" is the board's `blank_text` (spaces, controls and invisible format characters);
  - if both are empty, the exercise is skipped with `an item has neither text nor a picture description`;
  - an item with no picture and empty text skips with the same reason.
- **Plain-text fields:** zone label (200), zone description (500) and picture description (`targetImgDescription`, 1000) are `text_only`, then cut to the limit; the picture description is dropped, uncut, when the background is. When anything was cut, add one `changed` line per exercise: `"Some labels or descriptions were longer than Mathion allows and were cut"`.
- **Once-per-import lines:** these use `report.once(key, level, text, "exercise|exercises")`, counted per imported exercise. Each is added only when its condition holds:

  | key | level | text | when |
  |---|---|---|---|
  | `dnd-submit` | changed | `Drag-and-drop exercises now check on Submit, with the course's attempts; in Open edX each drop was checked` | every imported exercise whose `mode` is not `assessment` |
  | `dnd-assessment` | changed | `Drag-and-drop exercises in assessment mode now use the course's attempts instead of their own` | `mode="assessment"` (owner, 2026-12-15) |
  | `dnd-score` | changed | `Drag-and-drop scoring follows Mathion's rule: a placed decoy costs a point, and the maximum counts only items that belong in a zone` | every imported exercise |
  | `dnd-looks` | note | `Start messages, item colours and item widths of drag-and-drop exercises were not imported` | `feedback.start` is non-empty and not `Drag the items onto the image above.`, or `item_background_color` / `item_text_color` is non-empty, or an item's `widthPercent` is set as Open edX's JavaScript reads it (blank text, `0`, `false` and null are unset) |
  | `dnd-labels` | note | `Hidden zone labels are still read aloud to screen reader users` | `show_labels` is false |
  | `dnd-one` | changed | `With one item per zone, not every item can get its own zone; publishing will ask for a fix` | `one_per_zone` is set and `one_per_zone_solvable(board)` is false |
  | `dnd-twins` | note | `Some items have the same text but belong in different zones` | two items have equal text and different zone sets |
  | `dnd-rotated` | changed | `A JPEG background carries a rotation and shows unrotated; Open edX showed it rotated, so check the zone positions` | the background's `Picture.rotated` |
  | `dnd-item-picture` | changed | `Item pictures were dropped; their description became the item text, or their name when there was no description` | some item had a picture |
  | `dnd-weight` | note | `Exercise weights were not used` | `weight` is present and does not read as 1 |

- [ ] **Step 1: Write the failing tests.**

  | Test | Assertion |
  |---|---|
  | `test_question_text_from_html` | `"<p>Put <b>each</b> city</p>"` gives `text_md == "Put **each** city"` |
  | `test_empty_question_text_gets_default` | `text_md == NO_TEXT` |
  | `test_explanation_then_finish` | `"<p>Why</p>"` + `"<p>Well done</p>"` give `explanation_md == "Why\n\nWell done"` plus the finish line |
  | `test_default_finish_dropped` | `explanation_md is None` and no finish line |
  | `test_item_text_scripts` | `"H<sub>2</sub>O"` gives `"H$_{2}$O"`; `"x<sup>n+1</sup>"` gives `"x$^{\\text{n+1}}$"` |
  | `test_item_text_math_and_dollar` | `"a*b \\(x^2\\)"` gives `"a*b $x^2$"`; `"cost $5"` gives `"cost \\$5"` |
  | `test_messages` | `"<p>Yes</p>"` / `"<p>No</p>"` give `right == "Yes"` and `wrong == "No"` |
  | `test_long_texts_skip` | 501-character item text and a 1001-character message skip with their reasons |
  | `test_labels_cut_once` | a 250-character title, a 600-character zone description and a 1200-character picture description are cut to 200 / 500 / 1000, with exactly one cut line |
  | `test_item_picture` | `imageURL` set, `displayName` `""` and `imageDescription` `"A fox"` give text `"A fox"`; both empty skip |
  | `test_once_lines_count_exercises` | two exercises give `"…: 2 exercises"` for `dnd-submit` and `dnd-score`. Each of the other eight appears only when its condition holds (one test per key, parametrised) |

- [ ] **Step 2: Run them to watch them fail.**
  - Run: `cd backend && .venv/bin/pytest tests/test_olx_dnd.py -q`.
  - Expected: the new tests FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run the test file, `tests/test_olx_html_md.py` and `tests/test_olx_quiz.py`.**
  - Expected: PASS.

- [ ] **Step 5: Commit, after the review loop and the owner's OK.**
  - Message: `feat(dnd): import texts, messages and report lines of drag-and-drop exercises`

---

### Task 5: Wire the converter into check, build and apply

**Files:**
- Modify: `backend/mathion/olx/convert.py`:
  - add a `drag-and-drop-v2` branch to `_Converter.component`;
  - keep the attempts check for problems only;
  - add the `convert` parameter `draft`, and record the draft pictures the boards read;
  - in `_check`, add each board's background to `linked`.
- Modify: `backend/mathion/api/dnd_files.py`: add `draft_picture`, `DraftPictures` and `draft_pictures`.
- Modify: `backend/mathion/api/olx_import.py`: `build` passes `draft`.
- Modify: `backend/mathion/olx/apply.py`: refuse changed pictures, write the board, refresh its frame, sync the references.
- Create: `backend/tests/test_olx_dnd_import.py`

**Interfaces:**
- Consumes: `convert_board` (Tasks 3 and 4); `render_board`; `refresh_frame` and `sync_question_references` (`api/dnd_files.py`); `file_picture_info` (Task 1).
- Produces:
  - `convert(body: CheckBody, limits: Limits, draft: Mapping[str, Picture | None] | None = None) -> Plan`.
    - Without `draft` (check), pictures come from `body.static`: `{targets.static[e.path]: e.picture}` for every uploaded entry.
    - With `draft` (build), pictures are `draft`; the plan also gets:
      - `Plan.unread_backgrounds: set[str]`: backgrounds a board kept that were not in the draft;
      - `Plan.pictures_read: dict[str, Picture | None]`: each draft picture read by a board that was not skipped, with what was read.
  - `draft_picture(version_id: int, filename: str) -> Picture | None`: a png/jpg/jpeg/gif file read with `file_picture_info`; other names give `None`.
  - `DraftPictures`, a `Mapping[str, Picture | None]` over the version's file names from one query; a file is read with `draft_picture` on first use and kept.
  - `draft_pictures(db: Session, version_id: int) -> DraftPictures`: read in build before its rollback.

**Rules:**
- The exercise becomes `PlanItem("quiz", display_name, …, questions=[q])`.
- The title, slug and summary follow problems.
- Only problems get the `max_attempts` difference line. Open edX used an exercise's `max_attempts` only in assessment mode, which counts in `dnd-assessment` (ruling, 2026-12-15).
- In apply, a drag-and-drop question:
  - is stored with `board=render_board(q.board)`;
  - after the flush, `refresh_frame(db, version_id, question)` runs;
  - every question, of any type, then syncs with `sync_question_references(db, version_id, question)`, which replaces `sync_asset_references` there.
- Under apply's draft lock, which uploads and deletes also take, before anything is written:
  - `unread_backgrounds` join the missing-files 409;
  - `_pictures` reads each name in `pictures_read` again with `draft_picture`; a deleted file or any other result (size, rotation, readable or not) refuses with 409 "These pictures changed in the draft while the import was being built: <names>; delete the unfinished draft and import again" (Codex, 2026-12-15).

- [ ] **Step 1: Write the failing tests.**
  - They are route-level and use the made-up course helpers of `tests/test_olx_routes.py`; one unit holds an inline `drag-and-drop-v2` with background `/static/map.png`.

    | Test | Assertion |
    |---|---|
    | `test_check_counts_the_exercise_and_links_its_picture` | `summary["quizzes"] == 1`, `"map.png" in linked`, and the `dnd-submit` line is present |
    | `test_build_writes_board_with_frame_from_the_draft_picture` | `map.png` is uploaded as a real 400 × 300 PNG; after the build, the question has `type == "drag_and_drop"`, frame `{"width": 400, "height": 300}`, rendered `text_html` on its items, and keys matching the patterns |
    | `test_build_links_the_background` | an `AssetReference` with this question's id and `map.png`'s asset id exists, so `student_may_get` allows the file |
    | `test_build_refused_when_background_not_in_draft` | without the upload, the build returns 409 and its detail lists `map.png` |
    | `test_unreadable_draft_picture_imports_without_background` | `map.png` is uploaded with garbage bytes of the planned size; the build returns 200, `board["background"] is None`, and the report has `could not be read as a picture` |
    | `test_skipped_exercise_does_not_stop_the_unit` | a unit with a bad exercise (`data="{"`) and a problem imports the problem, and the report has the skip line |
    | `test_unit_order_titles_and_attempts` | a unit holding page, exercise, problem keeps that item order and the unit's title rules; a problem with `max_attempts="3"` against the course's 2 gives the attempts-difference line; exercises get none (`test_exercise_attempts_get_no_per_exercise_line`) |

- [ ] **Step 2: Run them to watch them fail.**
  - Run: `cd backend && .venv/bin/pytest tests/test_olx_dnd_import.py -q`.
  - Expected: FAIL. Today the component is reported as "not supported".

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run the new file and every `tests/test_olx_*.py`.**
  - Expected: PASS. The golden tests still pass, since the golden course has no exercise yet.

- [ ] **Step 5: Commit, after the review loop and the owner's OK.**
  - Message: `feat(dnd): import drag-and-drop exercises into a draft`

---

### Task 6: Golden course, round trip and the browser pass

**Files:**
- Create: `backend/tests/fixtures/olx/course/static/dnd-map.png`. It is a made-up, viewable 400 × 300 PNG (solid colours, real IDAT), written by a function added to `make_pictures.py`.
- Create: `backend/tests/fixtures/olx/course/vertical/u_dnd.xml`. It holds two inline exercises, with `data` in single-quoted attributes:
  - **"Rivers"**: background `/static/dnd-map.png`; zones with `uid`; one zone past the right edge; a decoy; one item in the older `zone` form and one with `zone: "none"`; an item with `imageURL` and a description; the default `finish`.
  - **"Lost map"**: background `/static/not-there.png`.
- Modify: `backend/tests/fixtures/olx/course/sequential/seq_practice.xml` (add the unit).
- Regenerate: `frontend/src/tests/fixtures/olx-course.tar.gz` (`build_tar.py`), and `olx-golden/body.json`, `check.json` and `build.json`.
- Test: `backend/tests/test_olx_golden.py` (unchanged) and `frontend/src/tests/olxGolden.test.ts` (unchanged).

- [ ] **Step 1: Add the fixture files and the unit. Rebuild the tar.**

- [ ] **Step 2: Run the golden tests to watch them fail.**
  - Run: `cd frontend && npm test -- --run src/tests/olxGolden.test.ts`.
  - Expected: FAIL, because `body.json` differs.

- [ ] **Step 3: Regenerate the golden files.**
  - Use the documented order: vitest with `GOLDEN_UPDATE=1`, then pytest with it, then both again without it.
  - Read the diff of `check.json` and `build.json`. It must show:
    - "Rivers" imported, with the clamp line;
    - "Lost map" imported with the missing-picture line;
    - the `dnd-submit`, `dnd-score` and `dnd-item-picture` lines, each with `2 exercises` or `1 exercise` as applies;
    - no "not supported" line.

- [ ] **Step 4: Run the full suites.**
  - `cd frontend && npm test -- --run`: exit 0, with no "Errors" or "Unhandled" line.
  - `npm run check`: 0 errors.
  - `cd backend && .venv/bin/pytest -q`: all pass.

- [ ] **Step 5: Browser pass in Chrome** (agent-browser, dev servers on 127.0.0.1, scratch course "DnD import pass").
  1. Import `olx-course.tar.gz` through Versions → Import from Open edX. Check the report shows the lines from Step 3.
  2. Open "Rivers" in the editor. The picture shows, and the zones sit where the fixture puts them (the clamped zone at the right edge). The decoy and the older-form item show their zones.
  3. Open "Lost map": there is no picture, the frame has the zones' shape, and the background dialog offers an upload.
  4. Live preview "Rivers": drag one item, Submit, and see the score.
  5. Check the 115 % zoom at a width of at least 1400 px.
  - Write each check's result in the ledger. The scratch course is deleted at the slice gate, with the owner's OK.

- [ ] **Step 6: Commit, after the review loop and the owner's OK.**
  - Message: `test(dnd): golden import of drag-and-drop exercises`

---

## Slice gate (after Task 6)

1. Run the full suites again.
2. Whole-branch review: Opus + Fable, then Codex in a clean copy.
3. Safari steps for the owner, one at a time: the imported board's picture and zones at 115 %, and a drag in live preview.
4. The owner's OK to merge.
5. Release work then follows, the owner's call:
   - `site/authoring.html` and the author docs mention the drag-and-drop type and its import;
   - the release notes.
