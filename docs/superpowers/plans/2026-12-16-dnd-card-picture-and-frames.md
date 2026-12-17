# DnD card: picture button and frames Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the drag-and-drop editor card, the Zones and Items frames always show, and an empty picture box offers a "Choose picture…" button.

**Architecture:** Card-only changes in `BoardAnswers.svelte`; `BoardPicture.svelte` gains an optional snippet that the card passes in and the zones dialog does not.

**Tech Stack:** Svelte 5 runes, TypeScript, vitest with mount/flushSync (jsdom loads no component CSS, so looks are pinned from the `?raw` source).

**Spec:** `docs/superpowers/specs/2026-12-16-dnd-card-picture-and-frames-design.md`

## Global Constraints

- Frame: `1px solid var(--border)`, `border-radius: var(--radius)`, `padding: 3px`.
- "None yet" line: `padding: 0 8px`, `min-height: calc(var(--control-h) + 2px)`; no hover tint; not a list.
- Button text "Choose picture…", `Button` variant `secondary`, name "Choose background for question N" (the line link's name).
- Button shows only with `ctx.canText` and only while `board.background === null`; disabled and titled exactly as the line link (`openReason`).
- No change to the zones dialog, the student view or any dialog. Code comments one short line.
- Frontend checks: `npm test -- --run` exit 0 with no FAIL/Unhandled line; `npm run check` 0 errors (baseline 11 warnings).

## Review Focus

1. A picture arriving from another author while the dialog is open (box button gone) → Cancel puts focus on the line link, not `<body>`. Test in Task 2.
2. Zones drawn before any picture → the button stays clickable and drawn above the zone outlines. Test in Task 2 (source rule) and the browser pass.
3. A tall, thin or wide, low board → text and button scroll in the box and Tab reaches the button. Browser pass in Task 2.
4. The empty box is not the "Picture description" region, so the button is never inside it. Test in Task 2.
5. Read-only (archived version) → no button, box text only. Test in Task 2.

---

### Task 1: Frames always show

**Files:**
- Modify: `frontend/src/components/editor/quiz/board/BoardAnswers.svelte` (empty-list branches ~258 and ~293, styles)
- Test: `frontend/src/tests/BoardAnswers.svelte.test.ts`

**Interfaces:**
- Produces: an empty list renders `<div class="board-empty"><p class="board-none">None yet</p></div>` in place of the bare `<p class="board-none">`.

- [ ] **Step 1: Write the failing tests** (in the "the card section" describe, beside 'each list sits in a thin grey frame')

```ts
it('an empty list keeps its frame, with None yet inside as one row-high line', () => {
  const frame = rule('.board-zones, .board-items, .board-empty');
  for (const d of ['border: 1px solid var(--border);', 'border-radius: var(--radius);', 'padding: 3px;']) expect(frame).toContain(d);
  const none = rule('.board-none');
  expect(none).toContain('padding: 0 8px;');
  expect(none).toContain('min-height: calc(var(--control-h) + 2px);');
  expect(rule('.board-add, .board-ask')).toContain('margin-left: 12px;');
  expect(rulesNaming('.board-none').join('')).not.toContain('margin-left');
});
it('an empty list is a framed line, not a list', async () => {
  await renderQuiz(new QuizServer([q({ id: 1, type: 'drag_and_drop', board: board({ zones: [], items: [] }) })]));
  const sec = section(cards()[0]!);
  const boxes = [...sec.querySelectorAll('.board-empty')];
  expect(boxes.map((b) => text(b))).toEqual(['None yet', 'None yet']);
  expect(sec.querySelector('.board-zones, .board-items')).toBeNull();
  expect(boxes.every((b) => b.querySelector('li') === null)).toBe(true);
});
```

Change the existing 'add links, None yet and the delete question line up with the row text' test to read `rule('.board-add, .board-ask')`, and rename it '…add links and the delete question line up with the row text'. Check `board()`'s defaults first; if `zones: [], items: []` is already its default, keep the override anyway for clarity.

- [ ] **Step 2: Run to see them fail**

Run: `cd frontend && npx vitest run src/tests/BoardAnswers.svelte.test.ts`
Expected: the two new tests and the changed one FAIL (no `.board-empty` rule or element; `margin-left` still on `.board-none`).

- [ ] **Step 3: Implement** — wrap both empty branches in `<div class="board-empty">`; add `.board-empty` to the frame rule's selector list (`.board-zones, .board-items, .board-empty`; its list-only `list-style` and `gap` do nothing on the div, so one rule stays); give `.board-none` the row padding and min-height with `display: flex; align-items: center`; drop `.board-none` from the `margin-left: 12px` rule. The test that reads the `.board-head, .board-none` texts must still read the same.

- [ ] **Step 4: Run the file and the board tests**

Run: `cd frontend && npx vitest run src/tests/BoardAnswers.svelte.test.ts src/tests/BoardItems*.test.ts src/tests/ZonesModal.svelte.test.ts`
Expected: all PASS.

- [ ] **Step 5: Browser pass** on the dev servers with a scratch course (ask the owner before writing dev data): a new DnD question shows two framed "None yet" lines, text lined up with "+ Add zone"; add a zone and an item, frames stay the same width and the text stays put. Screenshot Chrome and WebKit, compare.

- [ ] **Step 6: Review and commit** — Opus, then Codex on the uncommitted diff; owner OK; commit `feat(dnd): the zone and item frames show when a list is empty`, together with the design, the 2026-12-15 design's "Replaced" line and this plan.

### Task 2: "Choose picture…" in the empty box

**Files:**
- Modify: `frontend/src/components/editor/quiz/board/BoardPicture.svelte` (prop + empty branch + style)
- Modify: `frontend/src/components/editor/quiz/board/BoardAnswers.svelte` (`Dialog` type, `openDialog` callers, `closeDialog`, markup at the preview)
- Test: `frontend/src/tests/BoardSettings.svelte.test.ts` ("the background dialog" describe), `frontend/src/tests/BoardAnswers.svelte.test.ts`

**Interfaces:**
- Consumes: Task 1's markup (unchanged here).
- Produces: `BoardPicture` prop `empty?: Snippet` — rendered only while `board.background === null`; when given, the box shows `<div class="board-empty-pic"><div class="board-empty-in"><p>No background picture yet</p>{@render empty()}</div></div>` (the inner wrapper centres the pair: scoped CSS cannot reach the child Button) in place of the scrolling `.board-fallback`. Dialog variant becomes `{ kind: 'background'; from: 'box' | 'line' }`.

- [ ] **Step 1: Write the failing tests** (`BoardSettings.svelte.test.ts`, background describe; `box()` = `card().querySelector('.board-pic')!`, `pick()` = `[...box().querySelectorAll('button')].find((b) => text(b) === 'Choose picture…')`)

```ts
it('no picture: the box offers Choose picture…, which opens the background dialog', async () => {
  await renderQuiz(server({}, ['map.png']));
  const b = pick()!;
  expect(b.getAttribute('aria-label')).toBe('Choose background for question 1');
  expect(b.closest('[role="region"], .board-fallback')).toBeNull();
  await click(b);
  expect(pictures().map((p) => p.value)).toEqual(['map.png']);
});
it('Cancel from the box button gives focus back to it; a save moves focus to Change', async () => {
  // Cancel → document.activeElement === pick(); then open again, pick map.png, Save →
  // pick() undefined and focus on byName(card(), 'Change background of question 1').
});
it('Cancel after a picture arrived from elsewhere puts focus on the line link', async () => {
  // Open from pick(); set s.questions[0].board.background = { file: 'map.png', description: '' } and
  // reload the card the way 'a background changed elsewhere reloads' does; Cancel →
  // focus on byName(card(), 'Change background of question 1').
});
it('the line link still opens the dialog and gets focus back', async () => {
  // click the '.board-bg-btn' element directly (byName now finds the box button first); Cancel →
  // document.activeElement is that '.board-bg-btn'.
});
it('a picture set, or set but failing, shows no button', async () => {
  // board with background map.png: pick() undefined; dispatch 'error' on the img → still undefined,
  // fallback text 'The picture map.png cannot be shown'.
});
it('the box button is disabled and titled exactly as the line link', async () => {
  // idle: both enabled. Then lock the card as the 'published block' test does (r.props.modal.block = …,
  // settle) or hold a board write pending; assert pick().disabled === link.disabled === true and
  // pick().title === link.title.
});
```

In `BoardAnswers.svelte.test.ts`:

```ts
it('read-only: an empty box has its text and no button', async () => {
  await renderQuiz(new QuizServer([q({ id: 1, type: 'drag_and_drop', board: board() })]), { version: { state: 'archived' } });
  expect(text(cards()[0]!.querySelector('.board-pic'))).toBe('No background picture yet');
  expect(cards()[0]!.querySelector('.board-pic button')).toBeNull();
});
it('the zones dialog draws the empty box with no button', async () => {
  // open 'Arrange zones of question 1' on a no-picture board: topPanel().querySelector('.board-pic button') is null.
});
it('the empty box sits above the zone outlines and scrolls when small', () => {
  // from BoardPicture?raw: the '.board-empty-pic' rule has 'position: absolute;', 'inset: 0;', 'z-index: 1;', 'overflow: auto;'.
});
```

If `renderQuiz`'s archived option does not hide `ctx.canText`, use the setup the "right to save goes" test uses (`r.props.modal.version = archived; perms = versionPermissions(archived)`).

- [ ] **Step 2: Run to see them fail**

Run: `cd frontend && npx vitest run src/tests/BoardSettings.svelte.test.ts src/tests/BoardAnswers.svelte.test.ts`
Expected: the new tests FAIL (no button in the box).

- [ ] **Step 3: Implement**
  - `BoardPicture`: `empty?: Snippet` prop; when `board.background === null && empty`, render the `.board-empty-pic` block (`padding: 8px`, `overflow: auto`, `z-index: 1`, text in the fallback's 12px muted style) around a `.board-empty-in` column (`margin: auto`, `gap: 8px`) instead of the scrollStop `<p>`; without `empty`, today's fallback is unchanged.
  - `BoardAnswers`: pass `empty` only when `ctx.canText`; the snippet is `<Button variant="secondary" data-action="board-pick" disabled={openReason !== null} title={openReason ?? undefined} aria-label={…}>Choose picture…</Button>` opening `{ kind: 'background', from: 'box' }`; the line link opens `from: 'line'`. Bind the `.board-answers` element (`rootEl`) and find the box button with `rootEl.querySelector('[data-action="board-pick"]')`. In `closeDialog`, background: `from === 'box' ? firstUsable(boxBtn(), bgBtn()) : bgBtn()`.
  - Fix every other `{ kind: 'background' }` the type check flags.

- [ ] **Step 4: Run the board tests, the whole suite and the check**

Run: `cd frontend && npx vitest run src/tests/Board*.test.ts src/tests/ZonesModal.svelte.test.ts`, then `npm test -- --run > <workspace>/t2.log 2>&1; echo $?` and `npm run check`
Expected: exit 0, no FAIL/Unhandled line; check 0 errors, 11 warnings.

- [ ] **Step 5: Browser pass** (scratch course, owner OK first): the button shows in a new question's box and opens the dialog; Cancel and Save focus as tested; zones drawn first stay visible under it; a 1000×150 and a 150×1000 board scroll and Tab reaches the button; an archived version shows no button. Chrome + WebKit screenshots compared; one Safari look to the owner.

- [ ] **Step 6: Review and commit** — Opus, then Codex; owner OK; commit `feat(dnd): a Choose picture button in the empty picture box`.

### Added during review: focus after a failed Add question

Codex found an older gap: `QuizBody.svelte`'s refresh after a failed Add question had no focus repair. Fixed in its own commit (owner): `resync()` returns the focused element, its card and the card order when a list lands; when focus has dropped (on `<body>` or a disabled button) and was on a card, the catch refocuses that element if still connected and enabled, else `fallbackTarget` of the card or `nearOf` it (which ends at Add question or the dialog's Close when no card is left). Tests in `QuizStructure.svelte.test.ts`, "The list refresh after a failed Add question".
