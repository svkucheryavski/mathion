# Drag-and-drop slice 3 (editor) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Authors create and edit drag-and-drop questions in the quiz editor: the picture, the zones, the items and the settings.

**Architecture:**
- **Already done:** slice 1 (backend) serves the full board in `QuestionResponse.board` and takes board saves at `PATCH /api/questions/{id}/board`, one part per request with its "before" (`backend/mathion/dnd/write.py`). Slice 2 drew the student board. This slice is frontend only.
- **Pure rules** (keys, geometry, hints, the parts each dialog sends) live in a new `lib/dnd/authoring.ts` and are unit-tested.
- **The card section** is a new `BoardAnswers.svelte`, shown by `QuestionCard` in place of the answers. It owns one save path that every dialog uses, so the stamp question (412), a stale part (409) and "zone no longer exists" (422) are handled in one place.
- **Dialogs** follow `ExplanationModal.svelte`: `ctx.edits.open/release` with an `EditHandle`, `useModalAsk` for the close question, and `ctx.checked` for the save.

**Tech Stack:** Svelte 5 (runes), TypeScript, vitest + jsdom.

**Spec:** `docs/superpowers/specs/2026-12-11-drag-and-drop-design.md`, mainly "Editor", "The board" (keys, geometry, limits, text) and "Publishing and published blocks".

## Global Constraints

- No new JavaScript packages. Svelte 5 only. Pointer events, no library.
- **Component tests** use `mount`, `unmount` and `flushSync` from `svelte`, or the existing `tests/support/quizHarness.svelte.ts`; never `@testing-library/svelte`.
- **A vitest run is green** only with exit 0 and no "Errors" or "Unhandled" line. Run the whole suite with `npm test -- --run`.
- **`npm run check`** stays at 0 errors and the same 11 warnings.
- Code comments are one short plain line. App CSS uses px.
- **Test data** is made up. The colleague's export (`docs/samples/course.*.tar`, `.superpowers/sdd/2026-12-11-dnd-feasibility/`) never goes into tests, fixtures, commits or Codex.
- Authoring is laptop-only (spec "Editor"); nothing here needs to fit 400 px.
- **Every board save** carries `X-Mathion-Base` (through `withBase`), sends one part, and sends only the fields the server's models allow: a zone is `{key, label, description, x, y, w, h}`, an item is `{key, text, zones, right, wrong}`. The `_html` fields and the frame are never sent.
- **Geometry** stays in whole hundredths of a percent (0 to 10000) everywhere in code; only the fields show percent.
- **Limits** (spec "The board"): 30 zones, 40 items; label 200, zone description 500, item text 1 to 500, messages 1000, picture description 1000 characters.
- **Board pictures** are drawn with `image-orientation: none`, as in the student view.
- **The 115 % zoom:** pointer maths in the zones dialog measure against the board's inner box, as the student view does (`innerBox` and `rectScale`).
- **Published blocks** (`ctx.canStruct` false, `ctx.canText` true): no adding or deleting zones or items, no drawing new zones, no "Items per zone" change, and no "Remove picture". Everything else stays editable.
- Wording of hints, titles and messages is plain, in the style of the existing quiz editor.

## Review Focus

1. **A save refused because the part changed elsewhere** (409 "Someone else changed this meanwhile.") **or because a zone was deleted meanwhile** (422 "zone no longer exists"): the card reloads the board, says why, and the dialog stays open with the author's input. Test in Task 3.
2. **A stamp refusal** (412) followed by "Keep mine": the same part is sent again with the new number and the same "before". Test in Task 3.
3. **A board with no picture, or a picture that fails to load,** in the card preview and the zones dialog: the frame box still draws in the frame's shape, with the picture's description or "No background picture yet". Tests in Tasks 2 and 6.
4. **A zone dragged or resized past the picture's edge, or drawn smaller than 1 %:** it is clamped to the server's rule, so what the author sees is what is saved. Tests in Tasks 1 and 6.
5. **A published block:** every add, delete, draw and "Items per zone" control is missing, and the remaining edits still save. Test in Task 7.

---

## Setup

- [ ] The branch `feat/dnd-editor` exists (made from main `4fee4824`).
- [ ] The workspace is `.superpowers/sdd/2026-12-13-drag-and-drop-slice3-editor/` (created by `sdd-workspace`).

### Task 1: Board rules for the editor

**Files:**
- Create: `frontend/src/lib/dnd/authoring.ts`
- Modify: `frontend/src/lib/quizAuthoring.ts`, `frontend/src/lib/checkedWrites.ts`
- Test: `frontend/src/tests/dndAuthoring.test.ts`

**Interfaces:**
- Produces (in `lib/dnd/authoring.ts`):
  - `AuthorZone = { key: string; label: string; description: string; x: number; y: number; w: number; h: number }`.
  - `AuthorItem = { key: string; text: string; text_html: string; zones: string[]; right: string; right_html: string; wrong: string; wrong_html: string }`.
  - `AuthorBoard = { frame: { width: number; height: number }; background: { file: string; description: string } | null; zones: AuthorZone[]; items: AuthorItem[]; one_per_zone: boolean; show_labels: boolean; show_borders: boolean }`.
  - `ItemCore = Pick<AuthorItem, 'key' | 'text' | 'zones' | 'right' | 'wrong'>`; `BoardSettings = Pick<AuthorBoard, 'one_per_zone' | 'show_labels' | 'show_borders'>`.
  - `BoardWrite`, a union mirroring the server: `{part: 'background', before, value}` (each `{file, description} | null`), `{part: 'settings', before, value}` (each `BoardSettings`), `{part: 'zones', before, value}` (each `AuthorZone[]`), `{part: 'item', before: ItemCore | null, value: ItemCore}`, `{part: 'delete_item', key, before: ItemCore}`, `{part: 'delete_zone', key, before: AuthorZone, decoys: string[]}`.
  - `newKey(prefix: 'z' | 'i', taken: Iterable<string>): string`: the prefix and 8 characters from `[a-z0-9]`, made with `crypto.getRandomValues`, never one in `taken`.
  - `normaliseZone(z: AuthorZone): AuthorZone`: the server's rule (`normalise_zone`): each of x, y, w, h rounded with `Math.round`, then x and y clamped to 0…9900, w to 100…(10000 − x), h to 100…(10000 − y).
  - `newZone(taken: Iterable<string>): AuthorZone`: a 20 % × 15 % zone in the middle (`x 4000, y 4250, w 2000, h 1500`), empty label and description.
  - `toPercent(n: number): string` ("12.5" for 1250, "7" for 700, at most two decimals); `fromPercent(text: string): number | null` (hundredths, rounded on the typed digits, a half away from zero; null unless a plain decimal with at most 7 whole digits: no exponent forms).
  - `itemCore(i: AuthorItem): ItemCore` and `zoneCore(z: AuthorZone): AuthorZone`: exactly the fields the server's models take, nothing else.
  - `zoneName(board: AuthorBoard, key: string): string`: "Zone 3" or "Zone 3, <label>", numbered by board order.
  - `itemLine(board: AuthorBoard, i: AuthorItem): string`: "<text> → 1, 3" (zone numbers in board order), or "<text> → decoy".
  - `decoysIfDeleted(board: AuthorBoard, zoneKey: string): string[]`: keys of the items whose `zones` is exactly `[zoneKey]`, in board order (the server's `DeleteZone` rule).
  - `oneZoneEach(board: AuthorBoard): boolean`: every real item (non-empty `zones`) can get its own correct zone; a port of `one_per_zone_solvable` (augmenting paths).
  - `boardHints(board: AuthorBoard): string[]`, in this order, each at most once:
    - `No background picture yet` (background null);
    - `No zones yet`; `No items yet`;
    - `Every item is a decoy` (items exist, none has a zone);
    - `Zone N is very small`, one per zone whose w or h is under 300 (3 %) *(my call: "under 3 %" read as a side)*;
    - `Zone N has almost the same centre as Zone M`, one per zone, naming the first earlier zone whose centre is under 500 away on both axes (added in review: the owner's slice 2 rule);
    - `Items with the same text go to different zones` (two items whose trimmed text is equal and whose zone sets differ);
    - `With one item per zone, not every item can get its own zone` (`one_per_zone` and not `oneZoneEach`).
- Produces (in `lib/quizAuthoring.ts`): `QuestionType` gains `'drag_and_drop'`; `AuthoringQuestion.board: AuthorBoard | null`.
- Produces (in `lib/checkedWrites.ts`): `writeBoard(qid: number, w: BoardWrite, base: number) => api.patch<AuthoringQuestion>('/api/questions/' + qid + '/board', w, withBase(base))`.

- [ ] **Step 1: Write the failing tests** in `dndAuthoring.test.ts` (made-up keys such as `zaaaaaaa1`):
  - `newKey makes the pattern and skips taken keys`: 200 calls match `/^z[a-z0-9]{8}$/`; with `crypto.getRandomValues` stubbed to give a taken key first, the second draw is returned.
  - `normaliseZone follows the server`: `{x: -5, y: 9950, w: 50, h: 20000}` → `{x: 0, y: 9900, w: 100, h: 100}`; `{x: 9000.6, w: 2000}` → `x 9001, w 999`.
  - `toPercent and fromPercent round trip`: 1250 ↔ "12.5", 700 ↔ "7", 1 ↔ "0.01"; `fromPercent('abc')` and `fromPercent('')` are null; `fromPercent('12.345')` is 1235 (rounded).
  - `zoneName and itemLine number zones by board order`.
  - `decoysIfDeleted lists only items left with no zone`: an item in `[Z1]` is listed, one in `[Z1, Z2]` is not, a decoy is not.
  - `oneZoneEach`: two items both only in Z1 → false; one in Z1, one in Z1 or Z2 → true; decoys ignored.
  - `boardHints in order`: a new board gives `['No background picture yet', 'No zones yet', 'No items yet']`; one case per remaining hint; a zone with w 299 gives `Zone 1 is very small`, w 300 gives none.
- [ ] **Step 2: Run** `cd frontend && npx vitest run src/tests/dndAuthoring.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** the module, the type change and `writeBoard`. Add `drag_and_drop: 'Drag and drop'` to `TYPE_LABEL` in `lib/quizFormat.ts` so the record stays complete.
- [ ] **Step 4: Run** the file (PASS), `npm run check` (0 errors, 11 warnings), and the whole suite into the workspace's `t1-vitest.log` (exit 0, clean).
- [ ] **Step 5: Commit** `feat(dnd): board rules for the editor`.

### Task 2: New question and the card's board section

**Files:**
- Create: `frontend/src/components/editor/quiz/board/BoardAnswers.svelte`, `frontend/src/components/editor/quiz/board/BoardPicture.svelte`
- Modify: `frontend/src/components/editor/QuestionTypePicker.svelte`, `frontend/src/components/editor/quiz/NewQuestionModal.svelte`, `frontend/src/components/editor/quiz/QuestionCard.svelte`, `frontend/src/lib/quizFormat.ts` (`questionHints`), `frontend/src/lib/assetContext.ts`, `frontend/src/tests/support/quizHarness.svelte.ts`
- Test: `frontend/src/tests/BoardAnswers.svelte.test.ts`, `frontend/src/tests/QuestionTypePicker.svelte.test.ts`

**Interfaces:**
- Consumes: Task 1's types, `zoneName`, `itemLine`, `boardHints`.
- Produces:
  - `AssetContext.fileSrc(filename: string): string` (course: `/assets/${versionId}/${filename}`; run: `/api/runs/${runId}/assets/${filename}`); `imgSrc(item)` calls it.
  - `BoardPicture.svelte` props `{ board: AuthorBoard; src: (file: string) => string; selected?: string | null }`: a box with `aspect-ratio: frame.width / frame.height`, the picture (`image-orientation: none`, alt = description), its description in the box when the picture fails or there is none ("No background picture yet"), and each zone outlined at its percent position with its number. It has no handlers; Task 6 layers the pointer on it.
  - `questionHints(type, options, precision, board?)`: for `drag_and_drop` it returns `boardHints(board)` (`[]` while board is null).
  - `BoardAnswers.svelte` props `{ q: AuthoringQuestion; n: number }`, read-only in this task:
    - the preview (`BoardPicture`, at most 320 px wide);
    - `Background: <file> · Change` (or `Background: none · Choose`);
    - `Zones` list: `Zone N`, the label, the description;
    - `Items` list in board order: `itemLine`;
    - the settings line: `One item per zone` or `Any number per zone`, then `labels shown|hidden`, `borders shown|hidden`.
    - Each control arrives with the task that wires it; this task renders none.
- `QuestionTypePicker` gets the fifth tile `Drag and drop`; `NewQuestionModal` sends `{ text_md, type: 'drag_and_drop' }` and shows no answer fields for it.
- `QuestionCard` shows `BoardAnswers` for `drag_and_drop` (choice → `ChoiceAnswers`, numeric and text → `KeyAnswer` as today) and passes `q.board` to `questionHints`.
- The harness's `q()` defaults `board: null`; its POST makes `board: newBoard()` (the server's new board: frame 800 × 600, background null, no zones or items, `one_per_zone` false, both `show_` true) for a `drag_and_drop` body. Add an exported `board(over)` helper for made-up boards.

- [ ] **Step 1: Write the failing tests.**
  - `QuestionTypePicker.svelte.test.ts`: `offers drag and drop as the fifth type`: five radios, the last labelled `Drag and drop`.
  - `BoardAnswers.svelte.test.ts` (with the harness):
    - `a new drag-and-drop question is created with its type only`: pick the tile, type a text, Create; the POST body is `{ text_md: 'Place the animals', type: 'drag_and_drop' }`; the card shows the chip `Drag and drop` and the hints `No background picture yet`, `No zones yet`, `No items yet`.
    - `the card lists zones, items and settings`: a made-up board with two zones (one labelled `Sea`), an item in both, a decoy, `one_per_zone` true and labels hidden shows `Zone 1`, `Zone 2, Sea`, `Fox → 1, 2`, `Cloud → decoy`, `One item per zone`, `labels hidden`, `borders shown`.
    - `the preview keeps the frame's shape and numbers the zones`: frame 400 × 200 gives `aspect-ratio: 400 / 200`; two zones show `1` and `2` at `left: 10%` and so on.
    - `a picture that fails shows its description; no picture says so` (Review Focus 3): fire `error` on the img and the description shows inside the box; with background null the box shows `No background picture yet`.
- [ ] **Step 2: Run** both files. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** both files and `QuizBody`, `QuizModals`, `KeyAnswer`, `ChoiceAnswers` test files (PASS); `npm run check`; the whole suite into `t2-vitest.log`.
- [ ] **Step 5: Commit** `feat(dnd): new drag-and-drop questions and their card`.

### Task 3: Saving a part, the item dialog and item delete

**Files:**
- Create: `frontend/src/components/editor/quiz/board/ItemModal.svelte`
- Modify: `BoardAnswers.svelte`, `tests/support/quizHarness.svelte.ts`
- Test: `frontend/src/tests/BoardItems.svelte.test.ts`

**Interfaces:**
- Consumes: `writeBoard`, `itemCore`, `newKey`, `QuizCtx` (`checked`, `edits`, `failed`, `patch`, `say`, `counted`).
- Produces, in `BoardAnswers.svelte`, the one save path every dialog gets as a prop:
  `save(w: BoardWrite, o: { ask: InPlaceAsk; own?: Ask; kind?: 'save' | 'delete'; still: () => boolean }): Promise<'saved' | 'reloaded' | 'kept' | 'failed'>`:
  - sends `ctx.checked({ ask, own, kind, settle: false, still, back: () => null, send: (b) => ctx.edits.track(writeBoard(q.id, w, b)) })`; the same `w` is resent after "Keep mine" (Review Focus 2);
  - **done:** `ctx.patch(q.id, { board: echo.board })`, `ctx.say('Saved')`, returns `'saved'`;
  - **409, or 422 whose detail contains `no longer exists`:** reloads the board (`listQuestions(ctx.itemId)`, then `ctx.patch(q.id, { board })` from the row with this id), returns `'reloaded'`; the dialog keeps its input and shows `Someone else changed this board meanwhile. It now shows the latest; check your change and save again.` (Review Focus 1);
  - **cancel or reload answer from the stamp question:** `'kept'` (cancel) or `'reloaded'` (Reload, after the same board reload);
  - **any other error:** `ctx.failed(e, q.id)` gives the message the dialog shows; returns `'failed'`.
  - **one save at a time** (spec "Saving"): while a save runs, the card's `saving` flag is set; every dialog's Save and every 🗑 is disabled with the title `Wait for the save to finish` (`WAIT_TITLE`).
- `ItemModal.svelte` props `{ q; board: AuthorBoard; item: AuthorItem | null; save; onClose(refocus: boolean) }`:
  - fields: `Text` (required, 1 to 500), `Correct zones` (one checkbox per zone, `zoneName`; none = decoy, with the note `No zone: this item is a decoy.`), `Message when right`, `Message when wrong` (each optional, up to 1000);
  - Save sends `{ part: 'item', before: item ? itemCore(item) : null, value }`, where a new item's key comes from `newKey('i', …)` made once when the dialog opens, and `value.zones` keeps board zone order;
  - unchanged → closes without a request; dirty → the usual discard question.
- The card's Items list gets ✎ per row (`Edit item <text>`), 🗑 per row (`Delete item <text>`, draft only) and `+ Add item` (draft only, disabled with title `At most 40 items` at 40).
- 🗑 asks in place, `Delete the item "<text>"?`, then sends `{ part: 'delete_item', key, before: itemCore(item) }` through `save` with `kind: 'delete'`.
- The harness answers `PATCH /api/questions/{id}/board` like `apply_write`: same part → unchanged board; stored part ≠ before → 409 `Someone else changed this meanwhile.`; else merge, set each `_html` to the escaped text, and answer the whole question. `hold`/`failNext` work on it as on other routes.

- [ ] **Step 1: Write the failing tests** in `BoardItems.svelte.test.ts`:
  - `add item sends one item with a new key and an empty before`: body `{part: 'item', before: null, value: {key: /^i[a-z0-9]{8}$/, text: 'Fox', zones: [Z1], right: '', wrong: ''}}`, header `X-Mathion-Base` set; the list shows `Fox → 1`; `Saved` is said.
  - `edit item sends the item as loaded as before`, with zones kept in board order when checked in reverse.
  - `an unchanged item dialog closes without a request`.
  - `delete asks first and sends the item as shown`.
  - `a stale item is reloaded and the dialog keeps the text` (Review Focus 1): the harness board is changed behind the card, Save gets 409, the list shows the new board, the dialog still holds the typed text and shows the sentence above.
  - `zone no longer exists reloads the board` (422 detail `zone no longer exists`).
  - `Keep mine resends the same part with the new number` (Review Focus 2): `refuseNext` on the board PATCH, click `Keep mine`, the second request has the same body and base 8.
  - `limits`: the Text field refuses saving when empty (Save disabled) and has `maxlength` 500; messages `maxlength` 1000; `+ Add item` is disabled at 40 items.
  - `one save at a time`: with the board PATCH held, the item 🗑 buttons are disabled with `Wait for the save to finish`; after release they are enabled.
- [ ] **Step 2: Run** the file. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the file, `BoardAnswers.svelte.test.ts` and `QuizBody.svelte.test.ts` (PASS); `npm run check`; the whole suite into `t3-vitest.log`.
- [ ] **Step 5: Commit** `feat(dnd): save board items from the editor`.

### Task 4: The settings dialog and the background dialog

**Files:**
- Create: `frontend/src/components/editor/quiz/board/BoardSettingsModal.svelte`, `frontend/src/components/editor/quiz/board/BackgroundModal.svelte`
- Modify: `BoardAnswers.svelte`, `tests/support/quizHarness.svelte.ts` (made-up course files and upload)
- Test: `frontend/src/tests/BoardSettings.svelte.test.ts`

**Interfaces:**
- Consumes: `save` (Task 3), `ctx.assetContext.list()`, `upload(file)`, `fileSrc(name)`.
- `BoardSettingsModal` (opened by ✎ on the settings line, `Edit board settings`):
  - `Items per zone`: radios `One` / `Any number` (draft only; in a published block it is shown as text);
  - checkboxes `Show zone labels`, `Show zone borders`;
  - the note `Zone labels are always read aloud to screen-reader users, even when hidden.`;
  - Save sends `{ part: 'settings', before: the three as loaded, value }`.
- `BackgroundModal` (opened by `Change` or `Choose`):
  - the version's pictures: course files whose extension is png, jpg, jpeg or gif (case-insensitive), as a radio list with a small thumbnail (`fileSrc`) and the file name; the current one selected;
  - `Upload new picture`: a file input (`accept=".png,.jpg,.jpeg,.gif"`); the uploaded file joins the list and is selected; an upload error shows in the dialog;
  - `Description` (up to 1000, the hint `Read aloud to screen-reader users instead of the picture.`);
  - `Remove picture` (draft only, when a picture is set) sends `value: null` after an in-place question;
  - Save sends `{ part: 'background', before: background as loaded, value: { file, description } }`; a 422 (unreadable picture, not a picture) shows its detail in the dialog.
- The harness's `/assets` GET answers a made-up file list set per test, and the upload POST adds a file.

- [ ] **Step 1: Write the failing tests** in `BoardSettings.svelte.test.ts`:
  - `settings send the three as before and value`.
  - `items per zone is text only in a published block` (with a published version from `mkVersion`).
  - `the background dialog lists pictures only`: files `map.png`, `Photo.JPG`, `notes.pdf` show the first two.
  - `picking a picture and a description saves the background`: body `{part: 'background', before: null, value: {file: 'map.png', description: 'A map'}}`; the card then shows `Background: map.png · Change`.
  - `an uploaded picture is selected`: upload `made-up.gif`; it is listed and checked.
  - `an unreadable picture keeps the dialog open with the reason` (422 `This picture cannot be read.`).
  - `remove picture asks first and is missing in a published block`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the file and the earlier board files (PASS); `npm run check`; the whole suite into `t4-vitest.log`.
- [ ] **Step 5: Commit** `feat(dnd): board settings and background picture in the editor`.

### Task 5: The zones dialog: fields and saving

**Files:**
- Create: `frontend/src/components/editor/quiz/board/ZonesModal.svelte`
- Modify: `BoardAnswers.svelte`
- Test: `frontend/src/tests/ZonesModal.svelte.test.ts`

**Interfaces:**
- Consumes: `save`, `normaliseZone`, `newZone`, `toPercent`, `fromPercent`, `zoneName`, `BoardPicture`.
- `ZonesModal` props `{ q; board; select: string | null; added: AuthorZone | null; save; onClose }`, Modal `width` 1100:
  - the large `BoardPicture` with the selected zone highlighted;
  - a zone list (radios `Zone N, label`) to pick the selected zone by keyboard;
  - the panel for the selected zone: `Zone N` (text), `Label`, `Description`, `Left %`, `Top %`, `Width %`, `Height %`. A number field applies on blur or Enter through `fromPercent` then `normaliseZone`, and shows the result (an invalid entry goes back to the stored value);
  - Save sends `{ part: 'zones', before: board.zones as loaded (each `zoneCore`), value: the edited list }`; unchanged → closes without a request.
- The card: `Arrange zones…` opens it with nothing selected; ✎ on a zone row (`Edit zone N`) opens it with that zone selected; `+ Add zone` (draft only; disabled with `At most 30 zones` at 30) opens it with `newZone(…)` added and selected. A new zone's Save is `before` = the zones as loaded, `value` = those plus the new one.

- [ ] **Step 1: Write the failing tests** in `ZonesModal.svelte.test.ts`:
  - `add zone opens the dialog with a 20 by 15 zone in the middle, selected`: fields `40`, `42.5`, `20`, `15`; Save sends the loaded zones plus the new one.
  - `edit zone opens with that zone selected`.
  - `typed percents are clamped as the server does` (Review Focus 4): `Left` 95 and `Width` 20 show `95` and `5`; `Width` `abc` goes back.
  - `a label and a description save with the zones`.
  - `an unchanged dialog closes without a request`.
  - `a stale zones save reloads the board` (409; the dialog keeps the edits).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the file and the earlier board files; `npm run check`; the whole suite into `t5-vitest.log`.
- [ ] **Step 5: Commit** `feat(dnd): arrange zones with fields`.

### Task 6: The zones dialog: draw, move and resize with the pointer

**Files:**
- Modify: `ZonesModal.svelte`, `frontend/src/lib/dnd/drag.ts` (gains `innerBox`), `frontend/src/components/items/quiz/DragDropQuestion.svelte` (imports `innerBox` from there)
- Test: `ZonesModal.svelte.test.ts`, `frontend/src/tests/dndDrag.test.ts`

**Interfaces:**
- Produces: `innerBox(el: HTMLElement, scale: number): { left: number; top: number; width: number; height: number }`, moved unchanged from `DragDropQuestion.svelte` to `lib/dnd/drag.ts`. Slice 2's border tests keep passing.
- A board point is `pointToBoard(clientX * k, clientY * k, innerBox(boardEl, rectScale(zoom)))` with `k = rectScale(zoom) / zoom`, as in the student view.
- On the large picture (listeners on `window` during a drag, as in slice 2; no pointer capture):
  - **press on empty space, draft only:** drag draws a new zone (key from `newZone`'s rule, empty label) from the press point to the pointer; on release it is normalised, added last and selected. A press that travels less than 4 px draws nothing and clears the selection;
  - **press on a zone:** selects it; dragging moves it by the pointer's travel, kept inside the picture (`normaliseZone`);
  - **press on the selected zone's corner handle** (bottom right, 12 × 12 px): dragging resizes it, at least 1 % each side;
  - Escape during a drag puts the zone back as it was before the press;
  - the field panel follows every change.
- The 30-zone limit also stops drawing (the press then only clears the selection).

- [ ] **Step 1: Write the failing tests** (stubbed `getBoundingClientRect`, `MouseEvent('pointerdown' | 'pointermove' | 'pointerup')` on the board and `window`):
  - `dndDrag.test.ts`: `innerBox subtracts the borders scaled to the rect`.
  - `ZonesModal`: `drawing on empty space adds a zone`: on a 400 × 200 box, press at (40, 20), move to (120, 80), release → a zone `x 1000, y 1000, w 2000, h 3000`, selected.
  - `a short press draws nothing`.
  - `moving a zone keeps it inside the picture` (Review Focus 4): drag a zone 300 px to the right → `x` is `10000 − w`.
  - `the corner resizes, not below 1 %`.
  - `Escape puts the zone back`.
  - `drawing is off in a published block`: a press on empty space draws nothing; moving still works.
  - `the 115 % zoom maps the press to the inner box`: as slice 2's zoom tests, with `--app-zoom` 1.15.
  - `a picture that fails still lets zones be drawn` (Review Focus 3).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the file, `dndDrag.test.ts` and `DragDropQuestion.svelte.test.ts` (PASS); `npm run check`; the whole suite into `t6-vitest.log`.
- [ ] **Step 5: Commit** `feat(dnd): draw, move and resize zones`.

### Task 7: Zone delete and the published block

**Files:**
- Modify: `BoardAnswers.svelte`
- Test: `frontend/src/tests/BoardAnswers.svelte.test.ts`

**Interfaces:**
- Consumes: `decoysIfDeleted`, `save`, `zoneName`.
- 🗑 on a zone row (`Delete zone N`, draft only) asks in place: `Delete Zone N?`, plus, when `decoysIfDeleted` lists items, `These items then become decoys: Fox, Wave.`. Confirm sends `{ part: 'delete_zone', key, before: zoneCore(zone), decoys }` through `save` with `kind: 'delete'`.
- In a published block (`ctx.canStruct` false): no `+ Add zone`, `+ Add item`, zone or item 🗑; the zones dialog draws nothing (Task 6); `Items per zone` is text (Task 4); no `Remove picture` (Task 4). Item ✎, zone ✎, `Arrange zones…`, `Change` and settings ✎ stay.
- In an archived version (`ctx.canText` false) the board section shows no controls at all.

- [ ] **Step 1: Write the failing tests:**
  - `deleting a zone names the items that become decoys and sends them`.
  - `a zone delete refused as changed reloads the board` (409 from the harness when another tab added an item to that zone).
  - `a published block hides adding and deleting` (Review Focus 5): none of the add or delete controls exist; an item edit still saves.
  - `an archived version shows the board without controls`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the board test files (PASS); `npm run check`; the whole suite into `t7-vitest.log`.
- [ ] **Step 5: Commit** `feat(dnd): delete zones, and the published block`.

### Slice gate

- [ ] **Run the whole suites:** the frontend suite (exit 0, clean), `npm run check` (0 errors, 11 warnings), and `.venv/bin/pytest -q` from `backend/` (nothing on the server moved).
- [ ] **Browser pass in Chrome** (agent-browser, run by me), on a made-up course in the dev database:
  - make a drag-and-drop question from "+ Add question"; upload a made-up picture as its background; draw three zones (one inside another), move and resize one, type exact values in the fields;
  - add items, one a decoy; change the settings; delete a zone and check the decoy message;
  - open the live preview and answer the question as a student;
  - two tabs: a stale item save and a stale zones save are refused and reload;
  - publish the block, then check that only the allowed edits are offered and still save;
  - the 115 % zoom (window ≥ 1400 px) while drawing and moving.
- [ ] **Safari checks for the owner,** one step at a time: drawing a zone, moving it, resizing it, at the 115 % zoom.
- [ ] **Whole-branch review:** Opus and Fable, then Codex in a clean copy that has its own `git init`. Then merge into `main` locally, with the owner's OK. A release then becomes possible again (spec "Slices"); it is the owner's call.
