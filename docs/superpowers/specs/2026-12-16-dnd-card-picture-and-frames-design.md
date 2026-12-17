# Drag-and-drop card: easy-to-find picture button, frames always shown

## Intent

The owner, after using the released drag-and-drop editor (v0.8.0):

1. It took them some time to find where to upload the background picture. The only control is
   a small text link, `Background: none · Choose`, beside the preview. The big grey box saying
   "No background picture yet" is where the eye goes, and it cannot be clicked.
2. The thin grey frames around the Zones and Items lists do not show on a new question. By the
   earlier design (2026-12-15, zone numbers, Part 2), an empty list shows "None yet" without a
   frame, so a new question has no frames at all.

## Approaches (picture)

- **A. A button in the empty box** (chosen by the owner): "Choose picture…" inside the grey
  box while there is no picture. It sits where authors already look, and only while it is needed.
- **B. A Background section** like Zones and Items, with its own heading and a button that is
  always visible. Rejected: a fourth section on the card, for a step done once per question.

## What changes (editor card only)

- **Picture button.** While a question has no background picture, the grey box in the card
  shows "No background picture yet" and, under it, a secondary button "Choose picture…". It
  opens the same background dialog as the "Choose" link. It shows only to someone who can edit
  the text (the same rule as the link) and is disabled, with the same tooltip, whenever the link
  is. Its screen-reader name is the link's: "Choose background for question N".
- Once a picture is chosen the button goes away and the line on the right reads
  `Background: <file> · Change`, as today. A picture that is set but cannot be shown keeps
  today's box (its description or "cannot be shown" text) with no button: "Change" is the way.
- **Frames.** The Zones and Items frames always show. An empty list is not a list: "None yet"
  sits in a box with the same frame (`1px solid var(--border)`, `border-radius: var(--radius)`,
  `padding: 3px`) and no hover tint; the text takes a row's `padding: 0 8px` and
  `min-height: calc(var(--control-h) + 2px)`, so it starts where a row's text starts. It leaves
  the shared `margin-left: 12px` rule, which still lines up "+ Add zone" and "+ Add item".

## What stays

The "Background: … · Choose/Change" line, the zones dialog's picture (no button there: the
button is passed in only by the card), the
student view, and all dialogs.

## Calls I made

- The "Choose" link stays on the line while there is no picture, so there are two ways in;
  removing it would leave the line as bare text "Background: none".
- Focus after the background dialog closes: back to the control that opened it when it is
  still on the page; when that was the box button and it is gone (a picture was saved, or
  arrived from another author meanwhile), focus goes to the line's link. The dialog state
  records which control opened it; the box button lies outside the parts column, so it is found
  from the card, not from that column.
- A focused box button that a late refresh removes (another author chose a picture) hands focus
  to the line's link. This runs before the quiz's own repair below, which then finds focus placed
  and stays out; the BoardSettings late-refresh tests guard that order.
- Found during review (older code, own commit): the question-list refresh after a failed Add
  question now repairs focus it takes away: the same control if still shown, else the card's
  pencil or the nearest card. Focus that was not on a card is left alone.
- The empty box with a button is a plain centred block (the text, then the button), not the
  scrolling "Picture description" region used for a long description, so the button is never
  announced inside a region with that name.
- In a very short or very narrow box (a wide, low board, or a tall, thin one, which a removed
  picture's shape can leave), the text and the button scroll inside the box. Accepted: Tab
  reaches the button and brings it into view, and the box keeps the board's shape by design.
- Zones can be drawn before a picture is chosen; their outlines stay drawn over the box, and the
  button sits above them, so it is always fully visible and clickable.
