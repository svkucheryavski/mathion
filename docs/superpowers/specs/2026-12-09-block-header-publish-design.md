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
