# Drag and drop: zone numbers in the editor — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The editor's three zone lists say "1. Sky" instead of "Zone 1, Sky", and an unlabelled zone says "1." with a muted "no label".

**Architecture:** One small component, `ZoneName.svelte`, draws a zone's name from its number and label. The zone list in the question card, the item dialog's checkboxes and the zones dialog's radios use it. `zoneName` in `lib/dnd/authoring.ts` and `zoneText` in `ZonesModal.svelte` are removed.

**Tech Stack:** Svelte 5 (runes), TypeScript, vitest.

**Spec:** `docs/superpowers/specs/2026-12-15-dnd-zone-numbers-design.md`

## Global Constraints

- Exact text: labelled "`{n}. {label}`" (label trimmed); unlabelled "`{n}.`" followed by "`no label`" in a muted span.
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
- Produces: `ZoneName.svelte` with props `{ number: number; label: string }`. Renders ONE outer `<span class="zone-name">` (so the flex labels in the dialogs treat it as one item) holding `{number}.`, one literal space, then the trimmed label, or `<span class="zone-none">no label</span>` (color `var(--muted)`) when the trimmed label is empty. "no label" is ordinary visible text (no `aria-hidden`).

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
