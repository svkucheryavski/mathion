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
