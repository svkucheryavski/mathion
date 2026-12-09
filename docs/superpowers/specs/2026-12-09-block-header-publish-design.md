# Block publishing on the header row — short design

Status: approved in conversation by the owner on 2026-12-09 (picture and approach); this note writes it down.
Part of publishing by block (`2026-12-07-block-publishing-design.md`, B7), on `feat/block-publishing`.

## Intent

In the course editor each block card now has a second line under its header for publishing: the state
("Published 09 Dec 2026" or "Draft") and the Publish / Unpublish button. The header row above it is almost
empty. The owner does not like the two rows and wants everything on the header row *(owner)*.

## Goals

- The block's state shows as a **pill on the header row**: grey "Draft", green "Published 09 Dec 2026"
  *(owner: grey for draft, green or blue for published)*.
- **Publish** and **Unpublish** sit on the header row, **just before the arrow buttons** *(owner)*.
- The question after Publish or Unpublish (with its Publish / Unpublish and Cancel buttons) opens on a
  **second row under the header**, only while it is open *(owner: "can be on the second row")*.

```
1. First        [Published 09 Dec 2026]  [Unpublish]          ✎  ›
2. Second       [Draft]                  [Publish]       ↑ ↓  ✎  ›
3. Third        [Draft]                                  ↑ ↓  ✎  ›
```

## Non-goals

- No change to the publishing rules, the server, the question texts, the toasts or focus after an answer.
- Sequence and item rows stay as they are.

## Approaches

- **Chosen: the shared header takes two optional spots** — one right after the title (the pill) and one
  just before the arrows (the button). Only block rows fill them. The publishing component keeps its logic
  and its question row and puts its pill and button into those spots.
- Dropped: drawing the publish line over the header with CSS positioning — keyboard and screen-reader order
  would follow the old layout, and long titles would collide with it.
- Dropped: moving the publishing logic into the shared header — block-only rules would land in the component
  the sequence and item rows share.

## The design

- **Pill** uses the version badges' colours: `--state-created-*` for Draft, `--state-published-*` for
  Published *(my call: green, as on the versions page; blue is the buttons' colour)*. Text as today:
  "Draft", "Published 09 Dec 2026".
- **Button** text is **Publish** (no block number: the row names the block); its accessible name stays
  "Publish block N" *(my call)*. Unpublish stays "Unpublish", greyed for a co-admin with the same tip. Who
  sees which button is unchanged: Publish on the next block to publish, Unpublish on the last published one.
- **Order on the row:** number and title, the pill, then (pushed right) the button, the arrows, the other
  header controls and the chevron — the buttons line up down the page *(my call)*.
- **Long titles** keep wrapping as today; the pill and the buttons never wrap or shrink *(my call)*.
- **While renaming a block**, the title field takes the row: the pill and the button hide until the rename
  ends *(my call)*.
- **The question row** opens under the header in place of nothing (today it replaced the strip). After an
  answer, focus goes where it goes today (the block header; Publish again after a Cancel).
- **Tests and pins:** the strip's tests move to the new places; the style check's markup, text and rule pins
  for the header and the publishing component change with it.

## Left to the builder

The snippet names and how the publishing component hands its pill and button to the header; the pill's exact
padding and size (as the version badges); the gap between pill and title.

## Addendum: no arrows when nothing can move (owner, 2026-12-09)

After seeing the header row, the owner asked to drop the arrows on a row that can move neither up nor down,
for example the only unpublished block when it is also the last *(owner)*. The rule applies to blocks,
sequences and items alike *(owner: "Everywhere")*:

- A row that can move neither up nor down shows no arrows. This covers the only unpublished block when it is
  also the last, the only block of a version, the only sequence in a block and the only item in a sequence.
- When only one direction is blocked, both arrows stay, with the blocked one greyed and its reason as its tip,
  as today.
- Nothing else changes: who may reorder, the reasons, and the other controls.
- **Focus safety net** *(owner, 2026-12-09, after Codex found about 20 rare races)*: every editor tree reload notes
  the focused control just before it stores the tree. If that control is gone afterwards and focus is on the page
  body, focus goes to the open window's panel if a window is open, else to the block or sequence header last used,
  else the course link. It runs one task later, after each
  place's own focus handling, and never moves focus that is elsewhere.

## Addendum: focus stays on a moved row (owner, 2026-12-09, "Fix now, Task 17")

Found in Chrome: a keyboard move of a block, sequence or item works, but focus falls to the top of the page
after every move. The arrow turns natively disabled while the move is saved, and Chrome drops focus from a
disabled control. Older than this branch (main does the same).

- While a move is saved, the arrows look disabled but stay focusable (`aria-disabled`); presses do nothing.
- An arrow that cannot move (the end of the list) stays natively disabled, as before.
- After the move and its reload, focus goes to the arrow that was pressed. If that arrow can no longer move,
  focus goes to the other arrow, else to the row's header (for an item, its Open button).
- This happens only while focus is on the page body or still on the pressed arrow; focus the person moved
  elsewhere stays where it is.
- If the person moves focus elsewhere during the move, that choice wins; if the browser then drops it (the
  keyed move re-inserts that row), focus goes back to it, never to the moved row (Codex).
- A press begun while the move is saved (Space or a mouse button held down) does nothing, even if it is
  released after the save (Codex).

## Addendum: a file used only in a draft block (owner, 2026-12-09, "Fix now, Task 18")

Carried from Codex (I3 of the Tasks 1-8 review). The run's files list hides mini-projects of unpublished blocks,
but the server still counts them as uses, so such a file showed "0 uses" and counted as Orphan while Delete
warned that it is in use.

- A file whose only uses are mini-projects the tab does not list reads "Used, not listed here" (a label, not a
  button) in the uses column, and counts under Referenced, not Orphan. The owner chose this wording, which names
  no cause: the list can also be out of date, or not loaded when the version is not available to the viewer.
- A file with listed uses shows its listed uses as before; Delete and its warning do not change.
- Replace of such a file says "Mini-projects that reference this file will continue to point at the new content."
  (Codex), as Delete already says "referenced by other mini-projects".
- While the mini-projects are still loading the column shows "—", as before.
