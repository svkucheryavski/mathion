# Drag and drop: zone numbers in the editor

Short design, approved by the owner on 2026-12-15 after the slice 4 Safari pass.

## Intent

The editor names a zone "Zone 1, Sky". The owner finds "Zone" redundant: the zones are already marked by
numbers on the board, and the item lines say "Cloud → 1". The editor should say "1. Sky".

## What changes

Every editor list of zones shows the zone's number, a full stop and its label: "1. Sky".
A zone without a label shows "1." and a muted "no label", so a line is never only a number.
In the question card's zone list, a zone's description follows its name after a dot: "1. Sky · The blue sky",
"1. no label · The top part of the map" (owner, after the browser pass). A zone without a description has no dot.
A no-break space follows the number and the description's dot, so neither is left alone on a line.
A long label wraps inside its row, never with an ellipsis, so the whole name stays readable (owner, after the
Safari pass). In the dialogs the radio or checkbox sits level with the name's first line.

The three lists:

- the zone list next to the board in the question card (`BoardAnswers.svelte`);
- the "Correct zones" checkboxes in the item dialog (`ItemModal.svelte`);
- the "Zones" radio list in the zones dialog (`ZonesModal.svelte`).

## What stays

- The student view and what screen readers hear there ("Zone 1, Sky", `lib/dnd/board.ts`).
- The zones dialog's heading for the selected zone ("Zone 2").
- Sentences: the hints ("Zone 2 is very small"), the delete question ("Delete Zone 1?") and the edit
  buttons' names ("Edit zone 1").
- The number on the board and the item lines ("Cloud → 1").

## Approaches

1. **One small component draws the name** (chosen): `ZoneName.svelte` takes the number and the label and
   draws "1. Sky" or "1." with the muted "no label". The three lists use it; `zoneName` in
   `lib/dnd/authoring.ts` and `zoneText` in `ZonesModal.svelte` go away.
2. A string helper returning "1. Sky": cannot style "no label" as muted.
3. The list's own markers (`<ol>` numbering): the checkbox and radio lists are not lists, and the spacing
   and screen-reader output would change for no gain.

## Calls I made

- The zones dialog's radio list changes too: it is a zone list like the other two.
- "no label" is plain muted text, not italic, as the editor's other muted notes are.
- A label is shown without spaces or invisible characters at its ends; one made only of them counts as no label.
- The card's zone list gets `role="list"`: with its markers hidden, Safari would not announce it as a list (Codex, plan review).

## Checks

Component tests for the three lists (labelled and unlabelled zones), the existing tests updated, a browser
pass on scratch course 23, and a Safari look by the owner.

# Part 2: zone and item rows like quiz answers

## Intent

The owner, after the Safari pass: the card's Zones and Items lists should stand out from the rest of the
card. Each zone and each item becomes a row in the same style as a choice question's answers, so every
question type lists its parts one way.

## Approaches

- **A. A grey box around each section** (border and light grey background). Splits the two lists clearly,
  but adds a box style used nowhere else in the cards: a box in a card in a dialog.
- **B. Each zone and item as an answer-style row** (chosen by the owner, who then added a thin frame per list). Reuses the look authors already
  know, and the row tint shows which far-right buttons belong to which row.

## What changes (card only, `BoardAnswers.svelte`)

- Each zone row and item row takes the answer row's box (`ChoiceRow.svelte` `.ans-row`): height
  `calc(var(--control-h) + 2px)` at least, `padding: 0 8px`, `border-radius: var(--radius)`, font size 13.5px.
- A row under the mouse gets the answer row's tint, `var(--focus-row)`.
- Each list (zones, items) sits in a thin grey frame: `1px solid var(--border)`, `border-radius: var(--radius)`,
  `padding: 3px` (owner, after the design). An empty list shows "None yet" as today, without a frame.
  (Replaced 2026-12-16: the frames always show; see 2026-12-16-dnd-card-picture-and-frames-design.md.)
- The pencil and bin hide until the mouse is over the row or the keyboard is on one of its buttons, and
  always show on touch screens, exactly as answer rows do (owner). Hidden buttons stay clickable and focusable.
- "+ Add zone", "+ Add item" and "None yet" move right to line up with the row text inside the frame, like "+ Add answer".

## What stays

The "Zones" and "Items" headings, "Arrange zones…", the settings line, both dialogs and the student view.
No green "correct" background: zones and items are not right or wrong on their own.

## Calls I made

- A row's text part and its buttons centre vertically, as in answer rows; inside the text part, the pieces keep a
  shared baseline.
- Zone names and item texts take the answer text colour `var(--text-2)`; a zone's description stays muted.
- The "Delete Zone 2?" question under a list lines up with the row text too, as answers indent theirs.
- A row's text sits in one part that wraps by itself, as in answer rows, so hidden buttons never leave a
  blank line under a long name, description or formula (Opus, code review).

## Checks

jsdom has no layout or hover, so tests pin the rules from the component source, as the Safari fixes do.
A browser pass on scratch course 23 in Chrome and WebKit (rows, tint, hidden buttons, keyboard focus, a
long wrapped name), and a Safari look by the owner.
