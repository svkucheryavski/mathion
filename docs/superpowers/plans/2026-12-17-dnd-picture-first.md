# Drag and drop card: the picture comes first — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The drag-and-drop card leads the teacher through picture → zones → items, removing the picture removes its zones safely, the "Background:" line goes, and every text says "picture".

**Architecture:** The server owns the rules (`dnd/write.py`): the removal write carries what it saw and clears zones, item zones and the frame in one write; zone and item writes are refused as stale when they would add to, or place zones on, a question whose picture is gone or changed. The frontend follows in two steps: first the writes it sends and the card (with the test harness's fake server mirroring the server), then the dialogs' behaviour.

**Tech Stack:** FastAPI + pydantic (backend/.venv, pytest on Postgres), Svelte 5 runes, vitest + jsdom.

**Spec:** `docs/superpowers/specs/2026-12-17-dnd-picture-first-design.md`

## Global Constraints

- Every user-facing text says "picture", never "background picture" (design point 4 lists them). Internal names (`background`, `BackgroundModal`, the archive field `board.background.file`) stay.
- Imports and archive uploads (`check_board`) get no new rule: old questions with zones and no picture still load.
- A published question: no change to what it may do; its removal refusal is the picture text, checked first.
- No new dependencies. Code comments are one short line.
- `npm test -- --run` green = exit 0 and no "Unhandled" line; `npm run check` stays at 0 errors / 11 warnings. One pytest run at a time.
- Tests that pass before the change are marked "(guard)": they pin today's behaviour that must survive.

## Review Focus

1. A removal racing another tab's zone or item change, or a late card refresh: the confirmation and the write come from one snapshot and never remove more than the confirmation counted (Task 1 stale tests, Task 3 snapshot test).
2. An old page (no `zones` in the removal, no `picture` in the zone write): removal with zones refused with the reload text (draft) or the published text (published); zone write taken as today (Task 1).
3. An imported question with zones but no picture: its rows still edit and delete, the zones dialog moves zones but draws none (Task 2, Task 3).
4. Focus after the line moves: closing the picture dialog from either place, and after removal, lands on a shown control, never `<body>` (Task 2, Task 3).
5. The empty box of a removed odd-shaped picture shows at 800 × 600, width included (Task 2).

---

### Task 1: Server rules and texts

**Files:**
- Modify: `backend/mathion/dnd/write.py`, `backend/mathion/api/questions.py:205-260`, `backend/mathion/dnd/score.py:8`, `backend/mathion/olx/dnd.py:49,478`
- Modify (golden texts): `frontend/src/tests/fixtures/olx-golden/check.json:97`, `frontend/src/tests/fixtures/olx-golden/build.json:86` (compared exactly by `backend/tests/test_olx_golden.py`)
- Test: `backend/tests/test_dnd_write.py`, `backend/tests/test_dnd_api.py`, `backend/tests/test_dnd_archive.py`, `backend/tests/test_olx_routes.py:794-812`, `backend/tests/test_olx_dnd.py:1328`, and any other backend test pinning a renamed text

**Interfaces:**
- Produces (JSON the client sends):
  - removal: `{"part": "background", "before": <Background>, "value": null, "zones": [<Zone>...], "items": [{"key": str, "zones": [str]}...]}`; `zones`/`items` optional (absent = a page from before).
  - zone write: `{"part": "zones", "before": [...], "value": [...], "picture": {"file": str | null}}`; `picture` optional (absent = a page from before).
  - `OutOfDate` exception in `write.py`; `questions.py` answers it 409 with detail `"This page is out of date. Reload it to remove the picture."` (not the CHANGED_ELSEWHERE text, so the client shows it as a failure, not a reload).

- [ ] **Step 1: Write the failing tests in `test_dnd_write.py`**

First give `_board()` a picture by default (`background={"file": "map.png", "description": ""}`) so zone and item tests keep adding to a question that has one; a test that needs none passes `background=None` (among them `test_background_set_and_stale` at `:222-228`, whose first write would otherwise be a no-op). Update the removal tests at `:229-234` to the new shape and outcome, and the text pin at `:281`.

```python
from copy import deepcopy
SEEN = lambda b: {"zones": b["zones"], "items": [{"key": i["key"], "zones": i["zones"]} for i in b["items"]]}
REMOVE = lambda b, **o: deepcopy({"part": "background", "before": b["background"], "value": None, **SEEN(b), **o})

def test_removal_clears_zones_items_and_frame():
    b = _board(frame={"width": 1000, "height": 150})
    out = _apply(b, REMOVE(b))
    assert out["background"] is None and out["zones"] == []
    assert [i["zones"] for i in out["items"]] == [[], [], []]
    assert [i["text"] for i in out["items"]] == ["item 1", "item 2", "item 3"]
    assert out["frame"] == {"width": 800, "height": 600}

def test_removal_stale_when_a_zone_description_changed():
    b = _board(); w = REMOVE(b)
    b["zones"][1] = {**b["zones"][1], "description": "new"}
    with pytest.raises(Stale): _apply(b, w)

def test_removal_stale_when_an_item_zone_changed():
    b = _board(); w = REMOVE(b)
    b["items"][2] = {**b["items"][2], "zones": [Z2]}
    with pytest.raises(Stale): _apply(b, w)

def test_removal_from_an_old_page_with_zones_is_out_of_date():
    b = _board()
    with pytest.raises(OutOfDate): _apply(b, {"part": "background", "before": b["background"], "value": None})

def test_old_page_removal_of_a_replaced_picture_is_out_of_date():   # the old shape is checked before `before`
    b = _board()
    with pytest.raises(OutOfDate): _apply(b, {"part": "background", "before": {"file": "old.png", "description": ""}, "value": None})

def test_zone_retry_after_success_is_noop_even_on_a_new_picture():  # the no-op comes before the picture check
    b = _board(); moved = {**b["zones"][0], "x": 50}
    saved = _apply(b, {"part": "zones", "before": b["zones"], "value": [moved, b["zones"][1]]})
    saved["background"] = {"file": "plan.png", "description": ""}
    assert _apply(saved, {"part": "zones", "before": b["zones"], "value": [moved, b["zones"][1]], "picture": {"file": "map.png"}}) is None

def test_new_zone_without_picture_is_stale():
    b = _board(background=None)
    with pytest.raises(Stale): _apply(b, {"part": "zones", "before": b["zones"], "value": [*b["zones"], _zone(3)]})

def test_new_item_without_picture_is_stale():
    b = _board(background=None)
    with pytest.raises(Stale): _apply(b, {"part": "item", "before": None, "value": _item(9, [])})

def test_zone_write_on_another_picture_is_stale():
    b = _board(); moved = {**b["zones"][0], "x": 50}
    with pytest.raises(Stale):
        _apply(b, {"part": "zones", "before": b["zones"], "value": [moved, b["zones"][1]], "picture": {"file": "old.png"}})

def test_zone_write_naming_no_picture_on_a_new_picture_is_stale():
    b = _board(); moved = {**b["zones"][0], "x": 50}
    with pytest.raises(Stale):
        _apply(b, {"part": "zones", "before": b["zones"], "value": [moved, b["zones"][1]], "picture": {"file": None}})

def test_zone_write_naming_its_picture_is_taken():
    b = _board(); moved = {**b["zones"][0], "x": 50}
    w = {"part": "zones", "before": b["zones"], "value": [moved, b["zones"][1]], "picture": {"file": "map.png"}}
    assert _apply(b, w)["zones"][0]["x"] == 50

def test_published_removal_names_the_picture():
    old = _board(); new = _apply(old, REMOVE(old))
    assert published_problem(old, new) == "The picture of a published question cannot be removed, only replaced."

# (guard) these pass today and must keep passing:
def test_removal_from_an_old_page_without_zones_works(): ...      # _board(zones=[], items=[]): old shape removes
def test_removal_of_a_gone_picture_is_noop(): ...                 # _board(background=None): a retry naming map.png as before → None
def test_existing_zone_moves_without_picture(): ...               # _board(background=None): zone 1 x=50 saved
def test_item_edit_without_picture_works(): ...                   # _board(background=None): item 1 renamed
def test_zone_write_without_picture_field_is_taken(): ...         # _board(): no `picture` key, zone 1 x=50 saved
```

- [ ] **Step 2: Run them**

Run: `cd /Users/svkucheryavski/Documents/Developing/mathion/backend && .venv/bin/pytest tests/test_dnd_write.py -q`
Expected: the new tests FAIL (no `OutOfDate`, zones kept, published text names zones); the guards pass.

- [ ] **Step 3: Implement in `write.py`, `questions.py`, `score.py`, `olx/dnd.py`**

- `BackgroundWrite` gains `zones: Annotated[list[_Zone], Field(max_length=MAX_ZONES)] | None = None` and `items: Annotated[list[_ItemZones], Field(max_length=MAX_ITEMS)] | None = None` (`_ItemZones(_Strict)`: `key: StrictStr`, `zones: list[StrictStr]`); `ZonesWrite` gains `picture: _PictureRef | None = None` (`_PictureRef(_Strict)`: `file: StrictStr | None`).
- `class OutOfDate(Exception)`.
- `apply_write`, background part, when `value is None`: after the existing no-op (picture already gone) and before the `before` check, no `zones` given while stored zones exist → `OutOfDate`; after the `before` check, `zones` given and `_zones(w.zones)` differs from the stored zones, or the item pairs differ from the stored `[{key, zones}]` → `Stale`; then clear zones, set every item's `zones` to `[]`, and set `frame` to `dict(NEW_FRAME)`.
- Zones part, after the existing no-op (`merged == stored`) and before the `before` check: `picture` given and `picture.file` differs from the stored picture's file (or `None`) → `Stale`; any merged key not stored before while there is no picture → `Stale`.
- Item part: a new item (`current is None`) while there is no picture → `Stale`.
- `published_problem`: the picture check moves first, text "The picture of a published question cannot be removed, only replaced."
- `questions.py`: in published mode, a removal of a stored picture is answered with the published picture text before `apply_write` runs (so an old page's removal of a published picture never gets the reload text); catch `OutOfDate` → 409 with the reload text; `_new_picture` text "The picture must be a png, jpg, jpeg or gif course file."
- `score.py`: `NO_PICTURE = "needs a picture"`. `olx/dnd.py`: "… was imported without its picture (…)" and "A JPEG picture carries a rotation …"; the two golden JSON files take the same words.

- [ ] **Step 4: API tests and existing fixtures**

`test_dnd_api.py` (all through `_w`, a PATCH with the base header):
- `test_old_page_removal_with_zones_gets_reload_text`: draft, picture and one zone; removal without `zones` → 409, that detail; board unchanged.
- `test_published_old_page_removal_gets_published_text`: published, same request → the published picture text.
- `test_removal_resets_the_frame` replaces `test_removing_the_picture_keeps_the_frame` (`:358-363`): removal with what it saw → zones `[]`, frame 800 × 600.
- The tests that add zones or items to a question with no picture (`:134-156`, `:254-306`, `:404-406`, `:426`, `:471-474`) write a picture first, before any baseline they measure (before `:402`'s numbers and lock, `:425`'s stamp and `:470`'s content time), so the picture write is not what the test sees change; the legacy removals at `:226-227` send `zones`/`items`.
- `test_save_without_picture_keeps_the_frame` (`:350-355`) stays pictureless (a readable picture would replace its 640 × 278 frame): it seeds the board with a zone and saves a settings change or a moved zone instead of adding one.
- `:497`: the second question has no picture, so its zone write becomes `_ok(...)` with a settings change, keeping the reference-sync coverage.
- Text pins: `test_dnd_api.py:457,565,585`, `test_dnd_score.py:182`, `test_olx_dnd.py:16,770`, `test_olx_dnd_import.py:172`.

Fixtures that build an imported pictureless board through editor writes store it straight into the question row instead (the editor can no longer make it): `test_dnd_archive.py` `_fill` (takes `db`; zones and items both) and `test_olx_routes.py` `_editor_board` (`:794-812`, used at `:859`, `:898`). `test_olx_dnd.py:1328`'s negative substring takes the new words, so it does not pass vacuously.

- [ ] **Step 5: Run the backend board tests, then the whole backend suite**

Run: `.venv/bin/pytest tests/test_dnd_write.py tests/test_dnd_api.py tests/test_dnd_archive.py tests/test_dnd_score.py tests/test_olx_dnd.py tests/test_olx_dnd_import.py tests/test_olx_dnd_picture.py tests/test_olx_routes.py tests/test_olx_golden.py -q`, then `.venv/bin/pytest -q -x` (check nothing else uses the test DB first).
Expected: all pass.

- [ ] **Step 6: Commit** (after Opus + Codex are clean and the owner's OK)

`feat(dnd): removing the picture removes its zones; no zones or items without a picture`

---

### Task 2: The writes the page sends, and the card

**Files:**
- Modify: `frontend/src/lib/dnd/authoring.ts`, `frontend/src/tests/support/quizHarness.svelte.ts`, `frontend/src/components/editor/quiz/board/BoardPicture.svelte`, `BoardAnswers.svelte`, `BackgroundModal.svelte` (title, removal confirmation and write), `ZonesModal.svelte` (zone payload and the changed-picture check)
- Test: `frontend/src/tests/BoardAnswers.svelte.test.ts`, `BoardSettings.svelte.test.ts`, `BoardSettingsMore.svelte.test.ts`, `ZonesModal.svelte.test.ts`, `QuizDialogWait.svelte.test.ts`, `dndAuthoring.test.ts`, and the fixture updates listed in Step 1

**Interfaces:**
- Consumes: Task 1's write shapes.
- Produces: in `authoring.ts`
  - `BoardWrite` background member gains `zones?: AuthorZone[]; items?: { key: string; zones: string[] }[]`; zones member gains `picture?: { file: string | null }`.
  - `shownFrame(board: AuthorBoard): { width: number; height: number }` — `{800, 600}` when there is no picture and no zone, else `board.frame`.
  - `removalOf(board: AuthorBoard): { before: Background | null; zones: AuthorZone[]; items: { key: string; zones: string[] }[] }` — one snapshot of the board as shown (picture, zones by `zoneCore`, item zones).
- Card controls (Task 3 relies on them): `button.board-change` ("Change picture…") in `.board-pic-line` under `.board-preview`, `[data-action="board-pick"]` in the empty box; `Dialog` background member `{ kind: 'background'; from: 'box' | 'change' }`.

- [ ] **Step 1: Fixtures first**

The harness `board()` (`quizHarness.svelte.ts:38-42`) gets a default picture (`{ file: 'map.png', description: '' }`) and `map.png` among the course files, as Task 1 does for `_board()`; a test that needs no picture says `background: null`. A question the fake server creates (`:290`) passes `background: null`, as the real route does; `BoardAnswers.svelte.test.ts:798-802`, which needs `map.png` missing, sets `lost.assets = []`. Run the board suites after this alone (`npx vitest run src/tests/Board*.svelte.test.ts src/tests/ZonesModal.svelte.test.ts src/tests/QuizDialogWait.svelte.test.ts src/tests/dnd*.test.ts`); expected: green except tests that pin "no picture" behaviour, which get `background: null` (for example `BoardItemsMore.svelte.test.ts:236-247`'s add-back test keeps a picture).

- [ ] **Step 2: Write the failing tests**

`dndAuthoring.test.ts`: `boardHints` of a board with no picture, no zones, no items is `['No picture yet']`; with no picture and one decoy item it keeps the decoy hint; `shownFrame` of a no-picture, no-zone 300 × 600 board is 800 × 600, and of one with a zone is 300 × 600; `removalOf` returns the shown picture, zones and item zones. Update the old hint assertions (`:187`, `:263`, `:268`), and add a guard: a board with a picture and empty lists still hints "No zones yet" and "No items yet".

`BoardAnswers.svelte.test.ts` (new describe "the picture comes first"):
- no picture: no "Add zone", no "Add item", no "Arrange zones…"; both empty frames say "Choose a picture first"; no `.board-bg`.
- no picture with an imported zone and item: their rows, pencils and 🗑 are there; "Arrange zones…" is there; still no "Add zone"/"Add item".
- with a picture: no `.board-bg`; `.board-pic-line` under `.board-preview` reads `map.png · Change picture…`, the description under it; the parts column's first heading is "Zones"; read-only (archived) shows the file name, no button.
- a 300 × 600 no-zone board: `.board-pic` has `aspect-ratio: 800 / 600` and `.board-preview` `max-width: 320px` (160px before).
- box text "No picture yet"; aria labels "Choose picture for question 1" and "Change picture of question 1".
- the existing tall-picture tests (`:250-263`) get real pictures; the old line and label assertions (`:113-116`, `:136`, `:154`, `:183-185`, `:224`, `:442`, `:459`, `:1091-1097`) move to the new line and labels.

`BoardSettings.svelte.test.ts` and `BoardSettingsMore.svelte.test.ts`: the focus tests switch from the line link to `button.board-change` (Cancel from Change → Change; a picture chosen from the box → Change; a focused box button removed by a late refresh → Change); the tests that need both controls at once (`BoardSettings:275-283`, `:342-373`) now use the box button with no picture and Change with one; the old labels and `.board-bg` (`BoardSettingsMore:26-27`, `:329`, `:442`, `:579`, `:584-599`) move too. The removal tests (`BoardSettings:155-165`, `BoardSettingsMore:477-497`) assert the request carries `zones` and `items`.

`ZonesModal.svelte.test.ts`: the exact zone-request assertions (`:127-130`, `:159-162`, `:291-293`) include `picture: { file: 'map.png' }`; a picture replaced elsewhere (same zones) → the first Save names map.png and is refused, after the reload the retry names plan.png; a late card refresh to plan.png after a zone was drawn on map.png → Save sends nothing and says "The picture changed meanwhile. Check the zones and save again."; the next Save names plan.png.

`BoardAnswers.svelte.test.ts` fixtures that must stay pictureless under the new default: `:792` (`server({ background: null })`, the published-rule order) and `:1096` (`board({ background: null, zones: [zone(Z1)] })`, so the empty box is really exercised). `QuizDialogWait.svelte.test.ts`: reusing the race at `:379-397`, a refresh that removes the picture while "Add item", "Add zone" or "Arrange zones…" waits to open → no dialog opens.

`BoardSettings.svelte.test.ts`: a confirmed removal leaves the card with no zones, every item "→ decoy", the box at 4:3, and focus on the box's "Choose picture…". The picture dialog's removal (here, because the zone-removing write lands in this task):
- title "Picture · question 1"; the existing confirmation (`BoardSettings.svelte.test.ts:160`) and title (`BoardSettingsMore.svelte.test.ts:280`) assertions take the new texts.
- Remove with 2 zones asks "Remove the picture map.png? Its 2 zones are removed too, and the items lose their zones."; with 1: "Its 1 zone is removed too"; with none: "Remove the picture map.png?". A 60-character file name shows whole.
- one snapshot: while the question asks, a late card refresh replaces map.png with plan.png and three zones; the confirmation shown and the request sent both name map.png and its 2 zones (and the server refuses it as changed elsewhere).
- a late refresh replaces map.png with plan.png before Remove is pressed, while the dialog still has map.png picked: the confirmation and the request both name plan.png.
- a late refresh that already removed the picture before Remove is pressed: no confirmation; Remove goes and focus moves to the first field (never `<body>`); "uploaded again" is reset.

- [ ] **Step 3: Run them**

Run: `cd /Users/svkucheryavski/Documents/Developing/mathion/frontend && npx vitest run src/tests/BoardAnswers.svelte.test.ts src/tests/BoardSettings.svelte.test.ts src/tests/BoardSettingsMore.svelte.test.ts src/tests/ZonesModal.svelte.test.ts src/tests/dndAuthoring.test.ts`
Expected: the new and switched tests FAIL.

- [ ] **Step 4: Implement**

- `authoring.ts`: the types and helpers above; `boardHints` pushes "No picture yet" and leaves out "No zones yet"/"No items yet" while there is no picture.
- `quizHarness.svelte.ts`: mirror Task 1 in the same order (removal with `zones`/`items` clears and resets the frame; without them and with zones → 409 with the reload text; the zone `picture` check after the no-op; new zone/item without picture → 409 changed elsewhere; `publishedProblem` checks the picture first, and the published-removal check runs before the write is applied; renamed texts at `:166`, `:171`, `:322`).
- `BackgroundModal.svelte`: the title; when Remove is pressed, take `removalOf(board)` once; when its picture is already gone, ask nothing, move focus to the first field, then set `loaded`, `picked`, `desc` from the board and reset `again` (so Remove goes); else build both the confirmation (its picture, its zone count, full name with `overflow-wrap: anywhere` in the ask) and the write `{ part: 'background', value: null, ...snapshot }` from it.
- `ZonesModal.svelte`: the dialog keeps `drawnOn`, the picture file when it opened (set again in `reloadZones`); the zone write adds `picture: { file: drawnOn }`. At Save, when another picture is shown than `drawnOn` and the dialog has edits, nothing is sent: the dialog says "The picture changed meanwhile. Check the zones and save again." and sets `drawnOn` to the shown picture. When no picture is shown any more, this check does not fire: Task 3's removed-picture handling applies.
- `BoardPicture.svelte`: aspect ratio from `shownFrame`; "No picture yet".
- `BoardAnswers.svelte`: `previewWidth` from `shownFrame`; drop `.board-bg` and its description; under `.board-preview` add `.board-pic-line` (`{file} · Change picture…`, the description below; read-only: the file name); `changeBtn()` replaces `bgBtn()` and searches `rootEl`; `keepPickFocus` and `closeDialog` use it (`from: 'change'` → `firstUsable(changeBtn(), boxBtn())`, `from: 'box'` → `firstUsable(boxBtn(), changeBtn())`); "+ Add zone", "+ Add item" only with a picture, and a waiting opener rechecks it in `still()`; "Arrange zones…" with a picture or with zones, rechecked the same way; an empty frame's text is "Choose a picture first" without a picture; the new aria labels.

- [ ] **Step 5: Run the board tests, the whole frontend and the check**

Run: `npx vitest run src/tests/Board*.svelte.test.ts src/tests/ZonesModal.svelte.test.ts src/tests/QuizDialogWait.svelte.test.ts src/tests/dnd*.test.ts`, then `npm test -- --run` and `npm run check`.
Expected: green, exit 0, no Unhandled line; check 0 errors / 11 warnings.

- [ ] **Step 6: Browser check on the scratch course** (Chrome via agent-browser + the WebKit probe): questions 1–5 of item 967; questions 4 and 5 boxes at 4:3 with the button whole; the picture line under question 3's map.

- [ ] **Step 7: Commit** (after Opus + Codex and the owner's OK)

`feat(dnd): the card asks for a picture first; removing it warns what goes`

---

### Task 3: The dialogs

**Files:**
- Modify: `frontend/src/components/editor/quiz/board/BackgroundModal.svelte`, `ZonesModal.svelte`, `ItemModal.svelte`
- Test: `frontend/src/tests/BoardSettings.svelte.test.ts`, `BoardSettingsMore.svelte.test.ts`, `ZonesModal.svelte.test.ts`, `BoardItemsMore.svelte.test.ts`

**Interfaces:**
- Consumes: Task 2's `removalOf`, the removal confirmation, the write types, `changeBtn()`/`boxBtn()` focus targets.

- [ ] **Step 1: Write the failing tests**

Picture dialog:
- refused as changed elsewhere (another tab added a zone): the dialog shows the stored picture and description, the course-picture list is read again from scratch (a file deleted elsewhere is gone, one uploaded in this dialog stays, an earlier list error is cleared; an upload finished before the fresh read began and since deleted elsewhere is gone too), "uploaded again" is reset, and a new Remove asks with "Its 3 zones". Both orders of the first and the fresh list reads end with the fresh list (a slow first read cannot undo it).
- (guard) the old-page refusal text shows as the dialog's error.

Zones dialog (`ZonesModal.svelte.test.ts`):
- an imported question with zones and no picture: zones move and the saved request carries `picture: { file: null }`; a drag on empty space draws nothing; a picture removed after the first `pointermove` and before `pointerup` leaves no new zone; drawing the 30th zone with a picture still keeps it (guard); the hint is "Choose a picture first to draw new zones."
- a new zone drawn, then the picture removed elsewhere: Save → reload → Save is off with "The picture was removed meanwhile. Choose a picture first."

Item dialog:
- a new item, picture removed elsewhere: Save → reload → Save off with "The picture was removed meanwhile. Choose a picture first."
- an imported item (no picture) deleted elsewhere while edited: Save → reload → Save off with "This item was deleted meanwhile. Choose a picture first to add it back." ((guard) with a picture, the add-back test stays.)

- [ ] **Step 2: Run them**

Run: `npx vitest run src/tests/BoardSettings.svelte.test.ts src/tests/BoardSettingsMore.svelte.test.ts src/tests/ZonesModal.svelte.test.ts src/tests/BoardItemsMore.svelte.test.ts`
Expected: the new tests FAIL; guards pass.

- [ ] **Step 3: Implement**

- `BackgroundModal.svelte`: on `reloaded` after a removal, set `loaded`, `picked`, `desc` from the board, reset `again`, and reload the course-picture list from scratch, keeping only pictures this dialog uploaded after that read began and clearing `listError` (the `onMount` loader becomes `loadFiles(fresh: boolean)`, and a read counter lets only the newest read set the list).
- `ZonesModal.svelte`: `canDraw` also needs a picture; the picture alone (not the whole `canDraw`, which the 30th zone turns false) is checked again before `zones.push()` on the first move past `TRAVEL` (`:276-283`) and in `endPress()`, which drops a zone drawn while the picture went as it drops a slip (`:346-348`); a drag whose push was skipped clears the selection itself (`choose(null)`), since `p.going` is already set, with the hint "Choose a picture first to draw new zones."; with no picture and zones not stored, Save is off with "The picture was removed meanwhile. Choose a picture first."
- `ItemModal.svelte`: with no picture and `loaded === null`, Save is off with "The picture was removed meanwhile. Choose a picture first." for a new item, "This item was deleted meanwhile. Choose a picture first to add it back." for one that existed.

- [ ] **Step 4: Run the board tests, the whole frontend and the check**

Run: `npx vitest run src/tests/Board*.svelte.test.ts src/tests/ZonesModal.svelte.test.ts`, then `npm test -- --run` and `npm run check`.
Expected: green, exit 0, no Unhandled line; 0 errors / 11 warnings.

- [ ] **Step 5: Browser check** (Chrome + WebKit probe): remove the picture of question 3 (scratch course), see the confirmation, the cleared zones and focus on Choose picture…; choose map.png again and see Change picture… take focus.

- [ ] **Step 6: Commit** (after Opus + Codex and the owner's OK)

`feat(dnd): the board dialogs handle a picture removed or changed meanwhile`
