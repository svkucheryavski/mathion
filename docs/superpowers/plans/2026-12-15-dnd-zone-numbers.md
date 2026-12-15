# Drag and drop: zone numbers in the editor — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The editor's three zone lists say "1. Sky" instead of "Zone 1, Sky", and an unlabelled zone says "1." with a muted "no label".
Task 2: the card's zone and item rows look like quiz answer rows, each list in a thin grey frame.

**Architecture:** One small component, `ZoneName.svelte`, draws a zone's name from its number and label. The zone list in the question card, the item dialog's checkboxes and the zones dialog's radios use it. `zoneName` in `lib/dnd/authoring.ts` and `zoneText` in `ZonesModal.svelte` are removed.

**Tech Stack:** Svelte 5 (runes), TypeScript, vitest.

**Spec:** `docs/superpowers/specs/2026-12-15-dnd-zone-numbers-design.md`

## Global Constraints

- Exact text: labelled "`{n}. {label}`" (label trimmed); unlabelled "`{n}.`" followed by "`no label`" in a muted span. As built: the space after the dot is a no-break space, and a label loses spaces and invisible characters at its ends (rulings; see the spec).
- Unchanged: the student view (`lib/dnd/board.ts` `zoneName`), the zones dialog heading "Zone 2", the hints, "Delete Zone 1?", "Edit zone 1", the board tags and the item lines.
- No new dependencies. Svelte 5 runes only. Code comments are one short line.
- Frontend tests run with `npm test -- --run` from `frontend/` (bare `npx vitest` fails the TZ pin).

## Review Focus

1. A label of spaces only — must read as unlabelled ("2. no label"), as today's trim does.
2. A label with spaces around it — shown trimmed ("2. Sea").
3. A zone added in the zones dialog before saving — its radio shows its new number ("3. New one").
4. Reordered or deleted zones — numbers follow board order in all three lists.
5. A long label without spaces — still wraps (`overflow-wrap: anywhere` on the rows stays).

Items 1–4 are pinned in Task 1's tests (raw `textContent` for the trim cases, since the harness `text()` collapses spaces); item 5 is checked in the browser pass.

---

### Task 1: ZoneName component and the three lists

**Files:**
- Create: `frontend/src/components/editor/quiz/board/ZoneName.svelte`
- Create: `frontend/src/tests/ZoneName.svelte.test.ts`
- Modify: `frontend/src/components/editor/quiz/board/BoardAnswers.svelte:12,232`
- Modify: `frontend/src/components/editor/quiz/board/ItemModal.svelte:11,202`
- Modify: `frontend/src/components/editor/quiz/board/ZonesModal.svelte:78,453`
- Modify: `frontend/src/lib/dnd/authoring.ts:112-117` (remove `zoneName`)
- Test (update): `frontend/src/tests/dndAuthoring.test.ts:130-133,142-144`, `BoardAnswers.svelte.test.ts:61`, `BoardItemsMore.svelte.test.ts:55`, `ZonesModal.svelte.test.ts:119,126,401,636,654,682`

**Interfaces:**
- Produces: `ZoneName.svelte` with props `{ number: number; label: string }`. Renders ONE outer `<span class="zone-name">` (so the flex labels in the dialogs treat it as one item) holding `{number}.`, a no-break space (ruling after the browser pass), then the trimmed label, or `<span class="zone-none">no label</span>` (color `var(--muted)`) when the trimmed label is empty. "no label" is ordinary visible text (no `aria-hidden`).

- [ ] **Step 1: Write the failing tests**

`ZoneName.svelte.test.ts` (mount/unmount/flushSync from svelte, not @testing-library):

```ts
it('shows the number and the trimmed label', () => { /* {number: 2, label: ' Sea '} → raw textContent exactly "2. Sea" (not normalised), no .zone-none */ });
it('shows a muted "no label" for a blank label', () => { /* {number: 1, label: '   '} → raw textContent exactly "1. no label", .zone-none text "no label" */ });
it('is one element', () => { /* the target holds exactly one child element, span.zone-name */ });
```

Update the existing expectations:

- `BoardAnswers.svelte.test.ts:61` → `['1. no label Left side', '2. Sea']`
- `BoardItemsMore.svelte.test.ts:55` → `['1. no label', '2. Lake']`
- `ZonesModal.svelte.test.ts:119` → `'2. Heart'`; `:126` → contains `'2. Heart'`; `:401` → `'1. no label'`; `:636` and `:654` → `['1. Lungs', '2. no label', '3. New one']`; `:682` → `['1. no label']`
- `dndAuthoring.test.ts`: delete the two `zoneName` tests and its import.

Add renumbering checks (they exist only in the zones dialog today):

- `BoardAnswers.svelte.test.ts` near `:295` (delete Zone 1 of two): after the delete, the card's zone list is the surviving zone as `'1. …'` and, after opening an item dialog, its checkbox reads the same.
- `ZonesModal.svelte.test.ts` near `:632`: right after typing the new zone's label, before the save, the radios read `['1. Lungs', '2. no label', '3. New one']`.
- `BoardAnswers.svelte.test.ts`: the card's `<ol class="board-zones">` has `role="list"`.

- [ ] **Step 2: Run them and watch them fail**

Run: `cd frontend && npm test -- --run src/tests/ZoneName.svelte.test.ts src/tests/BoardAnswers.svelte.test.ts src/tests/BoardItemsMore.svelte.test.ts src/tests/ZonesModal.svelte.test.ts src/tests/dndAuthoring.test.ts`
Expected: ZoneName fails (file missing); the updated expectations fail with the old "Zone 1" texts.

- [ ] **Step 3: Implement**

Create `ZoneName.svelte`. Add `role="list"` to `BoardAnswers.svelte`'s `<ol class="board-zones">` (`list-style: none` drops list semantics in Safari; same as `ChoiceAnswers.svelte:395`). In `BoardAnswers.svelte` render `<span class="board-name"><ZoneName number={i + 1} label={z.label} /></span>`; in `ItemModal.svelte` and `ZonesModal.svelte` render `<ZoneName …/>` in place of the old text, using the `#each` index (add one in `ItemModal`). Remove `zoneName` from `authoring.ts` and its imports, and `zoneText` from `ZonesModal.svelte`.

- [ ] **Step 4: Run the tests, the whole frontend suite and the check**

Run: the Step 2 command, then `cd frontend && npm test -- --run` and `npm run check`
Expected: all pass, exit 0, no "Unhandled"/"Errors" line; check 0 errors, 11 existing warnings.

- [ ] **Step 5: Browser pass**

On the dev servers, scratch course 23, version 43: the Rivers card shows "1. Sky", "2. Field", "3. Beach"; the Cloud item dialog shows the same three checkboxes; Arrange zones shows the same radios; Lost map shows "1. North". Clear a label in the zones dialog without saving: its radio reads "1. no label" with "no label" muted; then Cancel → Discard, nothing saved. Type a long label without spaces (60 × "a") in the zones dialog: it wraps in the radio list; Cancel → Discard. Look at the card list for a zone with no label and a description ("1. no label Left side"): if the two muted texts run together, rule in the ledger (separator or spacing) and tell the owner. Then the owner's Safari look.

- [ ] **Step 6: Commit (after the owner's OK)**

```bash
git add frontend/src/components/editor/quiz/board/ZoneName.svelte frontend/src/tests/ZoneName.svelte.test.ts \
  frontend/src/components/editor/quiz/board/BoardAnswers.svelte frontend/src/components/editor/quiz/board/ItemModal.svelte \
  frontend/src/components/editor/quiz/board/ZonesModal.svelte frontend/src/lib/dnd/authoring.ts \
  frontend/src/tests/dndAuthoring.test.ts frontend/src/tests/BoardAnswers.svelte.test.ts \
  frontend/src/tests/BoardItemsMore.svelte.test.ts frontend/src/tests/ZonesModal.svelte.test.ts
git commit -m "feat(dnd): the editor names zones \"1. Sky\""
```

---

### Task 2: zone and item rows like quiz answers, a frame per list

Spec: Part 2 of the design. Card only; the dialogs and the student view do not change.

**Files:**
- Modify: `frontend/src/components/editor/quiz/board/BoardAnswers.svelte` (styles only, ~:336-356)
- Test: `frontend/src/tests/BoardAnswers.svelte.test.ts`

**Interfaces:** none; class names stay (`board-zones`, `board-items`, `board-acts`, `board-name`, `board-text`, `board-add`, `board-none`).

**Review Focus (Task 2):**
1. Keyboard: tabbing onto a row's hidden pencil shows that row's buttons (`:focus-within`), with the focus ring visible.
2. Touch screens (`hover: none`): the buttons always show (pinned by source; no touch device here).
3. A long wrapped zone name, or an item with a wide formula that scrolls: the tint covers the whole row and the buttons stay at the right.
4. The "Delete Zone 2?" ask under the list (Delete / Cancel): it still works when the mouse leaves the row and its buttons hide; Cancel returns focus to the bin, and that row's buttons show again.
5. A disabled pencil or bin (only while a save or edit lock runs) shows on row hover with its reason title. The disabling itself is pinned by `BoardAnswers.svelte.test.ts` 'while a zone delete is sent…'.

Items 1, 3 and 4 are checked in the browser pass (Chrome and WebKit); item 5 there by setting `disabled` and a title on one row's buttons in the page (display only); item 2 by the source test. (Codex, plan review.)

- [ ] **Step 1: Write the failing tests**

jsdom loads no component CSS, so pin the rules from the source (`BoardAnswers.svelte?raw`, imported in Task 1's Safari fix as `boardAnswersSource`). Add a test-file helper `rule(selector: string): string` that returns the declarations of the top-level rule (outside any `@media` block) whose selector list is exactly `selector` (`''` if none). Tests, in `describe('BoardAnswers: the card section')`:

- `'each list sits in a thin grey frame'`: `rule('.board-zones, .board-items')` contains `border: 1px solid var(--border);`, `border-radius: var(--radius);`, `padding: 3px;`.
- `'zone and item rows have the answer row box'`: `rule('.board-zones li, .board-items li')` contains `min-height: calc(var(--control-h) + 2px);`, `padding: 0 8px;`, `border-radius: var(--radius);`, `font-size: 13.5px;`, `align-items: center;`.
- `'a row under the mouse gets the answer tint'`: `rule('.board-zones li:hover, .board-items li:hover')` contains `background: var(--focus-row);`.
- `'row buttons show only on hover or keyboard focus, always on touch'`: `rule('.board-acts')` contains `opacity: 0;` and `flex: 0 0 auto;` (as `ChoiceRow.svelte` `.row-acts`); `rule('li:hover > .board-acts, li:focus-within > .board-acts')` contains `opacity: 1;`; the source has an `@media (hover: none)` block whose `.board-acts` rule contains `opacity: 1;`, and that block comes after the top-level `.board-acts` rule (so it wins).
- `'names and item texts take the answer text colour'`: `rule('.board-answers')` contains `color: var(--text-2);`; neither `rule('.board-name')` nor `rule('.board-text')` sets a `color:` (they inherit it); `rule('.board-desc')` still contains `color: var(--muted);`.
- `'add links, None yet and the delete question line up with the row text'`: `rule('.board-add, .board-none, .board-ask')` contains `margin-left: 12px;` (1px frame + 3px padding + 8px row padding; the ask was added by a ruling in the browser pass).
- Added during the build (rulings and review minors): the card test checks each row is exactly `board-main` + `board-acts`; the row rule has `display: flex;` and `gap: 8px;` and no `flex-wrap: wrap`; `rule('.board-main')` as in Step 3; `.board-text` has the padding/negative margin pair; `.board-items .board-main` has `row-gap: 0.35em;`; the colour test checks every top-level rule naming `.board-main`, `.board-name` or `.board-text` (`rulesNaming`).

- [ ] **Step 2: Run them and watch them fail**

Run: `cd frontend && npm test -- --run src/tests/BoardAnswers.svelte.test.ts`
Expected: the six new tests fail (rules missing); the rest pass.

- [ ] **Step 3: Implement the styles in `BoardAnswers.svelte`**

Write the rules with exactly those selectors, as built: the row `.board-zones li, .board-items li` is `display: flex; align-items: center; gap: 8px;` plus the answer box and `overflow-wrap: anywhere;`, with no `flex-wrap`; each row's text goes in one `span.board-main` (`flex: 1 1 auto; min-width: 0; display: flex; flex-wrap: wrap; align-items: baseline; column-gap: 0.3em; padding-block: 0.35em;`), so the buttons stay beside it (ruling after the Opus review). `.board-text` gets `padding-block: 0.35em; margin-block: -0.35em;` and `.board-items .board-main` `row-gap: 0.35em;` (Codex and Opus minors). `.board-add, .board-none, .board-ask` comes after the existing `.board-none` and `margin: 0` rules so its margin wins. Drop the `color: var(--text)` from `.board-text` and the `.board-name { color: var(--text); }` rule; the card's `var(--text-2)` applies. Keep the formula comment.

- [ ] **Step 4: Run the tests, the whole frontend suite and the check**

Run: the Step 2 command, then `cd frontend && npm test -- --run` and `npm run check`
Expected: all pass, exit 0, no "Unhandled"/"Errors" line; check 0 errors, 11 existing warnings.

- [ ] **Step 5: Browser pass (restart my Vite first; it misses edits in this folder)**

Scratch course 23, version 43, read only (every dialog left by Cancel → Discard; uvicorn log shows no writes). Chrome via agent-browser and WebKit via the probe, at 1300 and 1500 px wide (either side of the 1400px zoom): Rivers and Lost map cards show framed lists, answer-style rows, tint and buttons on the hovered row only; Review Focus items 1, 3, 4 (open "Delete Zone 2?" and press Cancel) and 5. Compare the card with a choice question's answers in the same course. Then the owner's Safari look.

- [ ] **Step 6: Commit (after the owner's OK)**

```bash
git add frontend/src/components/editor/quiz/board/BoardAnswers.svelte frontend/src/tests/BoardAnswers.svelte.test.ts \
  docs/superpowers/specs/2026-12-15-dnd-zone-numbers-design.md docs/superpowers/plans/2026-12-15-dnd-zone-numbers.md
git commit -m "feat(dnd): zone and item rows look like quiz answers"
```
