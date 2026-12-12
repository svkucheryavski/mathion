# Drag-and-drop slice 2 (student view) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Students answer, submit, retry and see the answers for drag-and-drop questions in a quiz, in the course and in the admin's live preview.

**Architecture:**
- **Pure rules:** the placement rules (which zone is under a point, one item per zone, known keys, reveal states, spoken names) live in `lib/dnd/board.ts` and are unit-tested.
- **The component:** one Svelte component, `DragDropQuestion.svelte`, draws the board and handles clicks, keys and pointer drags. It reports the answer object to `QuizItem` like the other four question types.
- **Already done:** slice 1 (merged, main `d58af479`) already serves the student board, the reveal key and the scoring.

**Tech Stack:** Svelte 5 (runes), TypeScript, vitest + jsdom.

**Spec:** `docs/superpowers/specs/2026-12-11-drag-and-drop-design.md`, mainly "Student view", "Scoring" (Submit rule) and "Constraints".

## Global Constraints

- No new JavaScript packages. Svelte 5 only. Pointer events, no library (spec "Mouse and touch").
- **Component tests** use `mount`, `unmount` and `flushSync` from `svelte`, never `@testing-library/svelte`.
- **A vitest run is green** only with exit 0 and no "Errors" or "Unhandled" line.
- **`npm run check`** (svelte-check) stays at 0 errors. On main today it gives 0 errors and 11 warnings, and no new warning may be added.
- Code comments are one short plain line. App CSS uses px, like the existing quiz components.
- **Test data** is made up. The colleague's export (`docs/samples/course.*.tar`, `.superpowers/sdd/2026-12-11-dnd-feasibility/`) never goes into tests, fixtures, commits or Codex.
- Students receive only the allowed board fields, and nothing in this slice asks the server for more.
- The board must work, and not break the page, at 400 px. Phones are not a target.
- The 115 % zoom: measure pointer positions against the board box's on-screen rectangle (`getBoundingClientRect`), as fractions, never as CSS pixels.
- Marks use words and icons, never colour alone. Focus rings stay visible. VoiceOver checks wait for the beta pass.
- **jsdom** has no `PointerEvent`, `setPointerCapture` or `requestAnimationFrame`:
  - tests dispatch `new MouseEvent('pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel', {bubbles: true, clientX, clientY, button: 0})`;
  - the code listens for move, up and cancel on `window` during a drag, with no pointer capture;
  - tests stub `requestAnimationFrame`, and the element's `getBoundingClientRect`.

## Review Focus

1. **A stored answer that is not an object** (a list or a string after a malformed submit), **or that names unknown keys** (after a draft edit or unpublish): the board shows only known placements and never throws. Tests in Task 2 (`knownPlacements`) and Task 3 (`ignores a non-object or unknown value`).
2. **A board with no picture, or no zones** (a draft seen in the preview): the frame box still draws, every item stays in the list, and a click on the board does nothing. Test in Task 3.
3. **A picture that fails to load:** its description shows inside the box, and the zones still take items. Test in Task 3.
4. **The 115 % zoom:** a drop at a point lands in the zone that the fractions of the box name, and the dragged chip follows the pointer by the drag distance divided by the zoom. Test in Task 4.
5. **A quiz mixing drag-and-drop with other types:**
   - Submit needs a placement on every drag-and-drop question;
   - Try again focuses the first answer control, whatever its type;
   - the reveal shows every type.

   Tests in Task 6.

---

## Setup

- [ ] Create the branch from main: `git checkout -b feat/dnd-student` (main is at `d58af479` or later).
- [ ] The workspace is `.superpowers/sdd/2026-12-12-drag-and-drop-slice2-student/` (created by `sdd-workspace`).

### Task 1: The answer shape and the question type

**Files:**
- Modify:
  - `frontend/src/lib/types.ts`;
  - `frontend/src/stores/quizDrafts.svelte.ts`;
  - `frontend/src/stores/currentCourse.svelte.ts` (`recordQuizAttempt`);
  - `frontend/src/lib/studentSource.ts`;
  - `frontend/src/lib/preview/coldLoad.ts` (types only);
  - `frontend/src/components/items/QuizItem.svelte` (types and `checkExhaustive`);
  - the `value` prop type of `components/items/quiz/{SingleChoice,MultiChoice,Numeric,Text}Question.svelte`.
- Test: `frontend/src/tests/quizDrafts.svelte.test.ts`.

**Interfaces:**
- Produces (in `lib/types.ts`):
  - `export type Answer = number[] | string | Record<string, string>;`, which replaces every `number[] | string` answer type in the files above (`Draft`, `ItemStateEntry.last_answers`, `QuizSubmitRequest.answers`, `QuestionReveal.student_answer`, `StudentSource.submit`, `recordQuizAttempt`, `answersStillFit`, `remark`, `QuizItem`'s `answers`, `valueFor` and `setAnswer`, and the four components' `value`).
  - `StudentZone = { key: string; number: number; label: string; description: string; x: number; y: number; w: number; h: number }`, with geometry in hundredths of a percent, 0 to 10000.
  - `StudentBoardItem = { key: string; text_html: string }`.
  - `StudentBoard = { frame: { width: number; height: number }; background: { url: string | null; description: string } | null; zones: StudentZone[]; items: StudentBoardItem[]; one_per_zone: boolean; show_labels: boolean; show_borders: boolean }`.
  - `DragDropQuestion = QuestionBase & { type: 'drag_and_drop'; board: StudentBoard }`, added to the `Question` union.
  - `BoardKeyItem = { key: string; zones: string[]; right_html: string; wrong_html: string }`.
  - `QuestionReveal.board_key?: BoardKeyItem[] | null`.
- Produces (in `stores/quizDrafts.svelte.ts`): `holdsAnswers(a: Answer | undefined): boolean`. It is true for an object with at least one key; arrays and strings keep today's rule.

- [ ] **Step 1: Write the failing tests** in `quizDrafts.svelte.test.ts`:

```ts
it('an answer object holds answers once it has a placement', () => {
  expect(holdsAnswers({})).toBe(false);
  expect(holdsAnswers({ iaaaaaaaa: 'zaaaaaaaa' })).toBe(true);
  expect(holdsAnswers([])).toBe(false);
  expect(holdsAnswers(' ')).toBe(false);
});
it('a draft holding only an empty board answer is dropped', () => {
  // signed in as in the file's other setDraft tests
  setDraft(7, { '1': {} });
  expect(getDraft(7)).toBeUndefined();
  setDraft(7, { '1': { iaaaaaaaa: 'zaaaaaaaa' } });
  expect(getDraft(7)).toEqual({ '1': { iaaaaaaaa: 'zaaaaaaaa' } });
});
```

- [ ] **Step 2: Run** `cd frontend && npx vitest run src/tests/quizDrafts.svelte.test.ts`. Expected: FAIL, because the first assertion on the object answer returns false.
- [ ] **Step 3: Implement** the types above, `holdsAnswers`, and the wider answer types. Add `case 'drag_and_drop': return;` to `QuizItem`'s `checkExhaustive`; the question is drawn in Task 6.
- [ ] **Step 4: Run** the test file (PASS), then `npm run check`. Expected: 0 errors and the same 11 warnings.
- [ ] **Step 5: Run the whole frontend suite**, `npm test > ../.superpowers/sdd/2026-12-12-drag-and-drop-slice2-student/t1-vitest.log 2>&1; echo $?`. Expected: exit 0, and no "Errors" or "Unhandled" line.
- [ ] **Step 6: Commit** `feat(dnd): student answer shape and the drag-and-drop question type`.

### Task 2: Board rules

**Files:**
- Create: `frontend/src/lib/dnd/board.ts`, `frontend/src/lib/plainText.ts`
- Modify: `frontend/src/components/editor/quiz/QuizBody.svelte` (use `plainText` in `remove`, same behaviour)
- Test: `frontend/src/tests/dndBoard.test.ts`, `frontend/src/tests/plainText.test.ts`

**Interfaces:**
- Consumes: the Task 1 types.
- Produces (`lib/plainText.ts`): `plainText(html: string): string`. It parses inertly with `DOMParser`, removes `annotation` elements, takes `textContent`, folds whitespace runs into one space and trims.
- Produces (`lib/dnd/board.ts`):
  - `type Placements = Record<string, string>`, mapping an item key to a zone key.
  - `pointToBoard(clientX: number, clientY: number, rect: { left: number; top: number; width: number; height: number }): { fx: number; fy: number } | null`. It returns the position in hundredths of a percent of the rect (0–10000), or null outside the rect or for a zero-size rect.
  - `zoneAt(zones: StudentZone[], fx: number, fy: number): string | null`. Edges count as inside. Of the zones containing the point, the smallest area wins, and a tie goes to the later zone.
  - `knownPlacements(value: Answer | null | undefined, board: StudentBoard): Placements`. A non-object, an array or null gives `{}`. Entries whose item key or zone key is not on the board are dropped, and so are non-string values.
  - `place(p: Placements, item: string, zone: string, onePerZone: boolean): { placements: Placements; bumped: string | null }`. It returns a new object. With `onePerZone`, any other item already in `zone` is removed and returned as `bumped`.
  - `unplace(p: Placements, item: string): Placements`, which returns a new object.
  - `itemsIn(p: Placements, board: StudentBoard, zone: string): StudentBoardItem[]`, in board order.
  - `zoneName(z: StudentZone): string`. It gives `"Zone 3"`, or `"Zone 3, <label>"` when the trimmed label is not empty.
  - `zoneSpoken(z: StudentZone, holds: string[]): string`. It joins the zone name, the trimmed description when not empty, and `"holds: a, b"`, or `"holds nothing"` when the zone is empty *(my call)*, with `", "`.
  - `type RevealState = 'right' | 'wrong' | 'left_out' | 'decoy_out' | 'decoy_placed'`.
  - `revealState(item: string, p: Placements, key: BoardKeyItem[]): RevealState`, following the spec's rule A table. An item missing from `key` counts as a decoy.

- [ ] **Step 1: Write the failing tests** in `dndBoard.test.ts`, with a made-up board: zones `zbig0000a` (x0 y0 w10000 h10000, number 1), `zsmall00b` (x1000 y1000 w2000 h2000, number 2, label "Paris"), `ztwin000c` (same rect as `zsmall00b`, number 3); items `ia0000000`, `ib0000000`, `ic0000000`.
  - `pointToBoard(150, 60, {left: 100, top: 50, width: 200, height: 100})` gives `{fx: 2500, fy: 1000}`. A point outside gives `null`. A width of 0 gives `null`.
  - `zoneAt(zones, 1500, 1500)` gives `'ztwin000c'` (the smallest, tie to the later zone). `zoneAt(zones, 8000, 8000)` gives `'zbig0000a'`. With only `[zsmall00b]`, `zoneAt(..., 9000, 9000)` gives `null`. `zoneAt([], 1, 1)` gives `null`.
  - `knownPlacements`:
    - `[1]`, `'x'`, `null` and `undefined` each give `{}`;
    - `{ia0000000: 'zbig0000a', iz9999999: 'zbig0000a', ib0000000: 'zgone0000', ic0000000: 5}` gives `{ia0000000: 'zbig0000a'}`.
  - `place` with `onePerZone` true: placing `ib` on a zone holding `ia` gives `bumped: 'ia0000000'` and leaves only `ib` there. With `onePerZone` false, both stay and `bumped` is `null`. The input object is unchanged (`toBe` a different object, and the original is equal to its copy).
  - `unplace` removes the key, and the input is unchanged.
  - `itemsIn` keeps board order.
  - `zoneName`: `"Zone 1"` for zone 1; `"Zone 2, Paris"` for zone 2; `"Zone 1"` for a label of `"  "`.
  - `zoneSpoken(zone2 with description 'Capital', ['Oslo', 'Rome'])` gives `"Zone 2, Paris, Capital, holds: Oslo, Rome"`. `zoneSpoken(zone1, [])` gives `"Zone 1, holds nothing"`.
  - `revealState`, with key `[{key: ia, zones: [zsmall00b]}, {key: ib, zones: [zsmall00b, ztwin000c]}, {key: ic, zones: []}]`:
    - `ia` on `zsmall00b` gives `'right'`; `ia` on `zbig0000a` gives `'wrong'`; `ia` absent gives `'left_out'`;
    - `ib` on `ztwin000c` gives `'right'`;
    - `ic` absent gives `'decoy_out'`; `ic` placed gives `'decoy_placed'`;
    - an item missing from the key and placed gives `'decoy_placed'`.

  In `plainText.test.ts`: `plainText('<p>a &amp; <b>b</b></p>')` gives `'a & b'`; a `<math><semantics><mi>x</mi><annotation encoding="application/x-tex">x</annotation></semantics></math>` gives `'x'`; `plainText('<p> a \n  b </p>')` gives `'a b'`.
- [ ] **Step 2: Run** `npx vitest run src/tests/dndBoard.test.ts src/tests/plainText.test.ts`. Expected: FAIL (the modules do not exist).
- [ ] **Step 3: Implement** both modules. Switch `QuizBody.svelte` `remove` to `plainText(...)`; its existing title is then `plainText(...).slice(0, 80) || ...`.
- [ ] **Step 4: Run** both files (PASS), plus `npx vitest run src/tests/QuizBody.svelte.test.ts` (PASS, unchanged).
- [ ] **Step 5: Commit** `feat(dnd): board rules for the student view`.

### Task 3: The board, click then click, and the keyboard

**Files:**
- Create: `frontend/src/components/items/quiz/DragDropQuestion.svelte`
- Test: `frontend/src/tests/DragDropQuestion.svelte.test.ts`

**Interfaces:**
- Consumes: Task 1 types; Task 2 `knownPlacements`, `place`, `unplace`, `itemsIn`, `zoneAt`, `pointToBoard`, `zoneName`, `zoneSpoken`; `plainText`.
- Produces: `DragDropQuestion.svelte` with props `{ question: DragDropQuestion; value: Answer | undefined; onanswer: (a: Placements) => void; disabled?: boolean; boardKey?: BoardKeyItem[] | null }`. `boardKey` is used in Task 5.
- **The DOM hooks** later tasks and tests use:
  - `.dnd-board`, the box;
  - `.dnd-zone[data-key]`, the zones;
  - `button.dnd-chip[data-key]`, placed items;
  - `button.dnd-item[data-key]`, items in the list;
  - `.dnd-list`, the list;
  - `button.dnd-back`, the "Back to the list" target;
  - `.dnd-live`, the polite live region.

**Layout** (spec "Student view", Layout):
- **Order:** the prompt as in the other types (`.text.prose.compact`, `{@html question.text_html}`, external links attached), then the board, then the list. Wrap them in `role="group"`, labelled by the prompt.
- **The box:** `.dnd-board` is `position: relative; width: 100%; aspect-ratio: <frame.width> / <frame.height>`.
- **The picture:** `<img src={background.url} alt={background.description}>` with `image-orientation: none`, filling the box. On `error`, or when `url` is null, it is replaced by `<p class="dnd-fallback">{description}</p>` inside the box. With no background there is no image, and the box keeps its border.
- **Zones:** each `.dnd-zone` is absolutely placed at `x/100 %`, `y/100 %`, `w/100 %` and `h/100 %`:
  - `role="button"` and `aria-label={zoneSpoken(zone, plain texts of itemsIn)}`;
  - `tabindex` is 0 while an item is picked up, else -1;
  - a visible tag `zoneName(zone)` only when `show_labels`;
  - class `bordered` only when `show_borders`.
- **Chips:** they sit in a separate layer, never inside a zone element. Per zone, a stack placed over the zone's rect holds its `button.dnd-chip`s, centred and stacked top to bottom. The text wraps and may overflow.
- **The list:** `.dnd-list` holds the unplaced items as `button.dnd-item`, in board order, wrapping. `button.dnd-back` follows it, shown only while an item is picked up.
- **Picked up:** the picked item or chip has `aria-pressed="true"` and a visible marked style.
- **Disabled:** every chip, item and `dnd-back` is `disabled`, the zones keep `tabindex="-1"`, and nothing can be picked up.

**Clicks** (spec "Click then click"):
- **Nothing picked up:** a click on an item or chip picks it up.
- **Something picked up:**
  - a click on the picked item or chip itself cancels, and this check comes first;
  - a click anywhere on `.dnd-board`, including on another chip, places the item in `zoneAt(pointToBoard(clientX, clientY, board rect))`;
  - a board click outside every zone does nothing, and the item stays picked up;
  - a click on `.dnd-list`, or on an item in it, puts the picked item back in the list.
- **Keyboard-made clicks:** a click with `event.detail === 0` on an item or chip picks it up and moves focus to zone 1, after `tick()`.

**Keys** (spec "Keyboard"):
- **On a zone or `dnd-back` while picked up:**
  - Tab, ArrowDown and ArrowRight move to the next of [zone 1 … zone N, dnd-back], wrapping to zone 1;
  - Shift+Tab, ArrowUp and ArrowLeft move to the previous one, wrapping;
  - each of these keys is handled, with `preventDefault`.
- **Placing:** Enter or Space on a zone places the item, and focus goes to the placed chip after `tick()`.
- **Back to the list:** Enter or Space on `dnd-back` puts the item back in the list, and focus goes to its list item.
- **Escape** on a zone, on `dnd-back`, or on the picked item or chip itself (after a mouse pick-up) cancels the pick-up and returns focus to the picked item's button.

**Live region** (`.dnd-live`, `aria-live="polite"`, visually hidden). The item text is `plainText(text_html)`:
- pick-up: `"<item> picked up; choose a zone; Esc cancels"`;
- place: `"<item> placed on zone <n>"`;
- with `one_per_zone`, a bump adds `" <other> moved back to the list"` to the same message;
- put back: `"<item> moved back to the list"`.

- [ ] **Step 1: Write the failing tests** in `DragDropQuestion.svelte.test.ts`.
  - **Setup:** mount with a made-up board: frame 400 × 200; zones Z1 (x0 y0 w5000 h10000, label "Left") and Z2 (x5000 y0 w5000 h10000, label "", description "Right half"); items IA ("Alpha") and IB ("Beta"). Stub the board's `getBoundingClientRect` to `{left: 0, top: 0, width: 400, height: 200, right: 400, bottom: 200}`. `onanswer` is a `vi.fn()`.
  - **Test names:**
  1. `draws the box with the frame's ratio`: `.dnd-board` style has `aspect-ratio` `400 / 200`.
  2. `labels show only with show_labels, but are always spoken`: with `show_labels: false` there is no visible tag text "Left", and Z1's `aria-label` starts with `"Zone 1, Left"`.
  3. `click an item, then the board, places it`: a click on IA, then a click on `.dnd-board` at clientX 300, clientY 100, calls `onanswer` with `{[IA]: Z2}`. The live text is `"Alpha placed on zone 2"`.
  4. `a board click outside every zone keeps the item picked up`. Use a board where Z1 covers only the left half and nothing else. A click at x 300 means no `onanswer`, and IA keeps `aria-pressed="true"`.
  5. `clicking the picked item again cancels`: `aria-pressed` goes back to false, with no `onanswer`.
  6. `a chip can be picked up and moved, even by a click on another chip`: with value `{[IA]: Z1, [IB]: Z2}`, a click on IA's chip, then a click dispatched on IB's chip at clientX 300, gives `onanswer({[IA]: Z2, [IB]: Z2})` (`one_per_zone` false).
  7. `a click on the list puts a picked chip back`: `onanswer({})`, and the live text is `"Alpha moved back to the list"`.
  8. `one per zone sends the other item back`: with `one_per_zone: true` and value `{[IB]: Z2}`, IA is placed on Z2. Then `onanswer({[IA]: Z2})`, and the live text is `"Alpha placed on zone 2 Beta moved back to the list"`.
  9. `keyboard: Enter picks up and focuses zone 1`: a click dispatched with `detail: 0` on IA. After settling, `document.activeElement` is Z1, Z1's `tabindex` is `0`, and the live text is `"Alpha picked up; choose a zone; Esc cancels"`.
  10. `keyboard: arrows cycle the zones and Back to the list, then wrap`: ArrowDown from Z1 goes to Z2, then `dnd-back`, then Z1. Shift+Tab from Z1 goes to `dnd-back`.
  11. `keyboard: Enter on a zone places and focuses the chip`: Enter on Z2 gives `onanswer({[IA]: Z2})`; focus is on IA's chip after the parent passes the new value back (re-render with that value).
  12. `keyboard: Escape cancels and returns focus to the item`: Escape on Z1 after a keyboard pick-up gives IA `aria-pressed="false"` and focus on IA. Escape on IA itself after a mouse pick-up (`detail: 1`) cancels too.
  13. `a picture that fails to load shows its description, and zones still work`: dispatch `error` on the `img`. `.dnd-fallback` then has the description text, and test 3's flow still places the item.
  14. `a board without picture or zones draws and keeps every item in the list`: background null and zones `[]`. Two `.dnd-item` are present, and a board click after picking up IA calls no `onanswer`.
  15. `ignores a non-object or unknown value`: value `[1]` shows 2 list items and 0 chips. Value `{[IA]: 'zgone0000', izzzzzzzz: Z1}` shows 2 list items and 0 chips.
  16. `disabled shows placements but nothing can be picked up`: with value `{[IA]: Z1}` and `disabled`, every `button` is disabled, and a click on IA's chip changes no `aria-pressed`.
- [ ] **Step 2: Run** `npx vitest run src/tests/DragDropQuestion.svelte.test.ts`. Expected: FAIL (no component).
- [ ] **Step 3: Implement** the component as described above. The placements shown are always `knownPlacements(value, board)`, and every change goes through `onanswer`. The component holds no copy of the answer, only the picked key.
- [ ] **Step 4: Run** the file (PASS), then `npm run check` (0 errors, no new warning).
- [ ] **Step 5: Commit** `feat(dnd): student board with click then click and the keyboard`.

### Task 4: Dragging with the mouse and touch

**Files:**
- Modify: `frontend/src/components/items/quiz/DragDropQuestion.svelte`
- Create: `frontend/src/lib/dnd/drag.ts`
- Test: `frontend/src/tests/DragDropQuestion.svelte.test.ts`, `frontend/src/tests/dndDrag.test.ts`

**Interfaces:**
- Produces (`lib/dnd/drag.ts`):
  - `appZoom(): number`, the parsed `--app-zoom` from `getComputedStyle(document.documentElement)`; 1 when missing or not a positive number.
  - `edgeScroll(clientY: number, viewportHeight: number): number`. It gives −12 within 40 px of the top, +12 within 40 px of the bottom, else 0 *(my call: 40 px edge, 12 px per frame)*.
  - `DRAG_THRESHOLD = 5`, in px of pointer travel.
- **The drag in the component:**
  - `pointerdown` (button 0) on an item or chip records the start point. The item or chip has `touch-action: none`.
  - While pressed, `pointermove`, `pointerup` and `pointercancel` are listened for on `window`.
  - After the pointer travels at least 5 px (`Math.hypot`), the press becomes a drag. The dragged button gets `transform: translate(dx / appZoom(), dy / appZoom())` and a raised style.
  - **While dragging:** a `requestAnimationFrame` loop calls `window.scrollBy(0, edgeScroll(lastY, innerHeight))` while that is not 0.
  - **`pointerup` during a drag:** over a zone (`zoneAt(pointToBoard(...))`), the item is placed there, with the same live text and bump as a click. Anywhere else, including over the list, the item goes back to the list (`unplace`), with live text only if it was placed before.
  - **After a drag:** the `click` that follows is swallowed (a flag cleared on the next tick), so it never picks up.
  - **`pointercancel`:** nothing changes, and the button returns to its place.
  - **Every end of a drag:** remove the window listeners, stop the loop and clear the transform.
  - **A press under 5 px:** no drag. The normal `click` runs the click-then-click rules.
  - **Disabled:** `pointerdown` does nothing.

- [ ] **Step 1: Write the failing tests.**
  - In `dndDrag.test.ts`:
    - `edgeScroll(10, 800)` gives −12; `edgeScroll(790, 800)` gives 12; `edgeScroll(400, 800)` gives 0.
    - `appZoom()` gives 1 by default. With `document.documentElement.style.setProperty('--app-zoom', '1.15')` it gives 1.15; reset afterwards.
  - In `DragDropQuestion.svelte.test.ts`, with the Task 3 board and rect, and `requestAnimationFrame` stubbed to queue callbacks that the test runs:
  1. `dragging an item onto a zone places it`: pointerdown on IA at (10, 250), a window pointermove to (300, 100), a window pointerup at (300, 100). Then `onanswer({[IA]: Z2})`, and a following `click` on IA does not pick it up (`aria-pressed` stays false).
  2. `a drag released outside every zone puts a chip back`: with value `{[IA]: Z1}`, drag IA's chip to (300, 400), which is below the board. Then `onanswer({})`.
  3. `a press that moves under 5 px is a click`: pointerdown at (10, 250), move to (13, 252), pointerup, then `click` picks IA up (`aria-pressed` true), with no `onanswer`.
  4. `pointercancel puts nothing anywhere`: a drag past 5 px, then pointercancel, gives no `onanswer`, and the button's `style.transform` is empty.
  5. `dragging near the window's bottom edge scrolls the page`: `window.innerHeight` is 800, with `scrollBy` spied. A drag moving to clientY 790, then running the queued frame once, calls `scrollBy(0, 12)`.
  6. `under the 115 % zoom the drop lands by the box's fractions`: `--app-zoom` is 1.15, and the board rect is `{left: 0, top: 0, width: 460, height: 230}`. A drop at (345, 115) gives `onanswer({[IA]: Z2})`. During the drag, a move of 115 px in x gives a transform of `translate(100px, …)`.
  7. `disabled ignores a drag`: no `onanswer`, and no transform.
- [ ] **Step 2: Run** both files. Expected: FAIL.
- [ ] **Step 3: Implement** `drag.ts` and the drag handling.
- [ ] **Step 4: Run** both files (PASS), plus the Task 3 tests (still PASS), and `npm run check`.
- [ ] **Step 5: Commit** `feat(dnd): drag items with the mouse and touch`.

### Task 5: The reveal

**Files:**
- Modify: `frontend/src/components/items/quiz/DragDropQuestion.svelte`
- Test: `frontend/src/tests/DragDropQuestion.svelte.test.ts`

**Interfaces:**
- Consumes: Task 2 `revealState`, `zoneName`.
- **With `boardKey` not null** (spec "With the answers"):
  - The board shows the placements from `knownPlacements(value)`. Every zone shows its tag `zoneName(zone)` and a border, whatever `show_labels` and `show_borders` say.
  - Each chip shows an icon: ✓ for `right` and ✗ for `wrong` or `decoy_placed`, each with visually hidden text "right" or "wrong".
  - The list is replaced by `.dnd-reveal`, a list with one row per item in board order *(my call: one list of every item under the board)*. Each row holds an icon, a mark word, the item text, and its details:

  | State | Mark (visible words) | Details |
  |---|---|---|
  | right | ✓ "Right" | right message |
  | wrong | ✗ "Wrong" | wrong message; "Belongs in: Zone 2, Zone 3" |
  | left_out | "Left out" | "Belongs in: …" |
  | decoy_out | "Decoy: belongs nowhere" | none |
  | decoy_placed | ✗ "Wrong, decoy: costs one point" | wrong message |

  - A message is `{@html}` of `right_html` or `wrong_html`, and is left out when empty.
  - "Belongs in" lists `zoneName` of the key's zones, in zone number order, joined with ", ".
  - No icon relies on colour alone. The words are always there.
- All buttons are disabled, and nothing can be picked up.
- With `boardKey` null, no reveal mark or "Belongs in" appears anywhere.

- [ ] **Step 1: Write the failing tests.**
  - **Setup:** zones Z1 "Left", Z2, Z3; items IA (zones [Z1], right "Yes A", wrong "No A"), IB (zones [Z2, Z3], wrong "No B"), IC (zones [Z1]), ID decoy (wrong "Not this one"), IE decoy. The value is `{IA: Z1, IB: Z1, ID: Z2}`, and IC and IE are left out.
  1. `the five reveal states read in words`. The `.dnd-reveal` row texts contain:
     - IA: "Right" and "Yes A";
     - IB: "Wrong", "No B" and "Belongs in: Zone 2, Zone 3";
     - IC: "Left out" and "Belongs in: Zone 1, Left";
     - ID: "Wrong, decoy: costs one point" and "Not this one";
     - IE: "Decoy: belongs nowhere", with no "Belongs in".
  2. `the reveal shows zone tags and borders whatever the settings`: with `show_labels` and `show_borders` false, each zone shows its tag text and has class `bordered`.
  3. `chips carry right and wrong marks`: IA's chip contains the hidden text "right", and IB's and ID's chips contain "wrong".
  4. `the key alone, with no placements, marks real items left out and decoys neutral`: value `undefined`.
  5. `before the reveal there are no marks`: `boardKey` null and the same value give no `.dnd-reveal`, and no chip text "right" or "wrong".
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** the reveal.
- [ ] **Step 4: Run** the file (PASS), and `npm run check`.
- [ ] **Step 5: Commit** `feat(dnd): the answers after the last attempt`.

### Task 6: Drag-and-drop in the quiz

**Files:**
- Modify: `frontend/src/components/items/QuizItem.svelte`
- Test: `frontend/src/tests/QuizItem.svelte.test.ts`

**Interfaces:**
- Consumes: Task 3 to 5 `DragDropQuestion` props; Task 1 `holdsAnswers`.
- **Dispatch:** `{:else if q.type === 'drag_and_drop'}`, then `<DragDrop question={q} value={valueFor(q.id)} onanswer={(a) => setAnswer(q.id, a)} disabled={frozen} boardKey={r?.board_key ?? null} />`.
- **Try again's focus selector** becomes `'input:not(:disabled), textarea:not(:disabled), button.dnd-item:not(:disabled)'`. The first in document order wins.
- **Submit:** nothing else changes. `allAnswered` already uses `holdsAnswers`, so Submit needs a placement on every drag-and-drop question.

- [ ] **Step 1: Write the failing tests**, in a new `describe('drag and drop')` with a made-up quiz `dndQuiz(id)`. Its questions are a drag-and-drop question 301 (the Task 3 board) and a single choice 302.
  1. `Submit waits for a placement on the board`: after choosing 302's option, Submit is disabled. After placing IA on Z2 (click on IA, then a click on the stubbed board at (300, 100)), Submit is enabled.
  2. `submit sends the placements`: the request body is `{answers: {'301': {[IA]: Z2}, '302': [3021]}}`.
  3. `the stored result shows the placements locked (D89)`: state with `attempt_count` 1, `last_answers {'301': {[IA]: Z1, izzzzzzzz: Z1}}` and a last score. IA's chip shows and is disabled, and there is no chip for the unknown key.
  4. `Try again clears the placements and focuses the first item`: after a submit with attempts left, Try again leaves no chips, and `document.activeElement` is the first `button.dnd-item`.
  5. `the reveal draws the board key`: auto-reveal on an exhausted state, with reveal `board_key` and `student_answer {[IA]: Z2}`. `.dnd-reveal` shows, and IA's row says "Wrong" when its key zones are `[Z1]`.
  6. `a stored answer of the wrong shape shows an empty board`: `last_answers {'301': [5]}` draws no chips and does not throw.
- [ ] **Step 2: Run** `npx vitest run src/tests/QuizItem.svelte.test.ts`. Expected: FAIL (nothing is drawn).
- [ ] **Step 3: Implement** the dispatch and the focus selector.
- [ ] **Step 4: Run** the file (PASS), the whole frontend suite into `t6-vitest.log` (exit 0, no "Errors" or "Unhandled" line), and `npm run check`.
- [ ] **Step 5: Commit** `feat(dnd): drag-and-drop questions in the student quiz`.

### Task 7: The live preview

**Files:**
- Modify: `frontend/src/lib/preview/coldLoad.ts` (`answersStillFit`), `frontend/src/lib/preview/previewSource.ts` (`drawable`)
- Test: `frontend/src/tests/previewColdLoad.test.ts`, `frontend/src/tests/previewSource.test.ts`, `frontend/src/tests/previewFixture.ts` (a made-up drag-and-drop question)

**Interfaces:**
- **`answersStillFit`, for a `drag_and_drop` question:** the saved answer must be a plain object (not an array or null). Every key must be a board item key, and every value a board zone key. Otherwise the saved state of that quiz is cleared, as today.
- **`drawable`, for a `drag_and_drop` reveal:** `r.board_key` must not be null. Its item keys must be exactly the board's item keys, as sets. Every zone key it names must be a board zone key. Otherwise the reveal throws `PREVIEW_CHANGED`, as today.
- The rules for the other types are unchanged.

- [ ] **Step 1: Write the failing tests.**
  - In `previewColdLoad.test.ts`:
    - `a saved board answer that still fits is checked again`: saved `{'105': {[IA]: Z1}}`; the check is posted with those answers.
    - `a saved board answer naming a gone zone or item clears the quiz`: `{[IA]: 'zgone0000'}`, and separately `{izzzzzzzz: Z1}`, are each cleared with no check request.
    - `a list saved for a board clears the quiz`: `{'105': [1]}` is cleared.
  - In `previewSource.test.ts`:
    - `the preview reveal draws a board key that fits`: it resolves with `board_key` and the tab's saved `student_answer`.
    - `a board key with another item set is a changed quiz`: one item missing, or one extra, rejects with `PREVIEW_CHANGED`.
    - `a board key naming an unknown zone is a changed quiz`: rejects with `PREVIEW_CHANGED`.
- [ ] **Step 2: Run** both files. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** both files (PASS), the whole frontend suite into `t7-vitest.log` (exit 0, clean), and `npm run check`.
- [ ] **Step 5: Commit** `feat(dnd): drag-and-drop in the live preview`.

### Slice gate

- [ ] **Run the whole suites:**
  - the whole frontend suite: exit 0, no "Errors" or "Unhandled";
  - `npm run check`: 0 errors, 11 warnings;
  - the whole backend suite: `.venv/bin/pytest -q` from `backend/`, to be sure that nothing on the server moved.
- [ ] **Browser pass in Chrome** (agent-browser, run by me). Use a made-up course on the dev database. Its drag-and-drop question is made through the board write API (`PATCH /api/questions/{id}/board`) with a made-up PNG, because the editor comes in slice 3. Check each of these against the spec's "Browser pass":
  - drag; click then click, including on a chip; the keyboard model;
  - a full zone; overlap (a small zone inside a big one); scrolling while dragging;
  - Try again, and the reveal's five states;
  - the 115 % zoom (window ≥ 1400 px) and 400 px.
- [ ] **Safari checks for the owner,** one step at a time: drag, click then click, and the 115 % zoom.
- [ ] **Whole-branch review:** Opus and Fable, then Codex in a clean copy that has its own `git init`. Then merge into `main` locally, with the owner's OK. No push and no release (spec "Slices": no release before slice 3).
