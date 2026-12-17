# Underline text actions: design

Owner, 2026-12-17: "can we underline all text which acts as action? Change picture, Add zone,
Add item, etc. So user can see that it is not just a text".

## The rule

**Clickable text with no box or fill around it is underlined at rest. Navigation is not.**

Navigation means the fixed wayfinding parts of the app: the header, the superuser panel's pills,
breadcrumbs, tabs, step lists, page headings, course cards, and the rows of the editor tree and of
the student course page (blocks, sequences, items, assets, mini-projects). A link inside a page's
content is underlined even when it opens another page, and so are other names in tables and lists.

Owner's choices: the whole app (authoring, teaching, superuser panel, student screens), actions and
in-page links but not navigation (option A), grey text buttons too, and names in tables and lists
on a page underlined like other links.

### Underlined

- **Blue text buttons:** + Add version, Import from Open edX, Import a Mathion archive (versions
  page), + Add block, + Add sequence, + Add item (in a sequence and on a drag-and-drop
  card), + Add answer, + Add explanation, + Add zone, Change picture…, Arrange zones…, the logo's
  Remove, the run overview's hints ("3 unassigned — open Roster" and the like), Do it now, Keep
  these values.
- **Grey text buttons:** every ghost Button: Cancel, Back, Retry, Dismiss, Remove, Close, Discard,
  Keep it, Reset to default, the setup steps' Skip for now and its other skip labels, Expand all /
  Collapse all on the student course page, Delete on an unfinished import, and the others. Also the
  roster's own text buttons: Clear selection (grey) and the banner's Dismiss (the banner's colour).
- **In-page links:** run and course names in the teaching tables, version names on the versions
  page, Back to Teaching, Open in new tab, Live preview, Download feedback, deadline links on the
  student course page, Continue to …, the "Course page" sample in the colours dialog, asset file
  names in a run.
- **Already underlined, moved onto the shared style:** the teaching tabs' text buttons (roster
  links and banner retries, groups, assets, mini-projects, side panel), the mini-project dialog's
  checklist button "Open Overview", and the link in the disabled-version banner.
- **Already underlined, unchanged:** the roster banner's two borderless retry dropdowns
  ("Retry N → group…", "Move the N not processed…") keep their own underline and focus ring; a
  dropdown does not move onto the shared style. Their `.ro-retry` rule is shared with the two retry
  buttons, so it is split: the dropdowns keep `text-decoration: underline` (for example on
  `select.ro-retry`), the buttons drop `text-decoration` from their base and `[aria-disabled]` rules
  (which keep the faint colour and cursor) and take the shared style. The class stays on all four.
  The gate's underline check moves to the dropdowns' rule; its `color: inherit` check, waiting-look
  and focus-ring pins stay.

### Not underlined

- **Navigation:** the app header (logo, Authoring, Teaching, your name, Logout); the superuser
  panel's pills and Sign out; breadcrumbs (teaching, the student sequence page, the mini-project
  page); the editor's course-name heading, block and sequence rows, item names and asset rows; the
  setup step list; course cards (title, Continue, Edit, Runs); the student course page's block
  headers and its sequence and mini-project rows; tabs (run tabs, Edit/Preview).
- **Controls:** boxed buttons (filled or outlined, including + Add question, + Upload and the
  Cancel and confirm buttons of inline and force-delete confirms), sortable table headers, progress
  and submission grid cells, framed toggles and filter pills, icon buttons, boxed dropdowns, a
  chip's ×, a submission entry's expand row, the drag-and-drop student view's chips and its Back to
  the list.
- **Course text:** an answer's click-to-edit text in the editor; links inside course text are
  already underlined and unchanged.
- **Footer:** "Powered by Mathion" is already underlined and unchanged.
- Everything here keeps its current hover behaviour.

## The look

- The underline takes the text's own colour, 1 px thick and 2 px below the text, as links in
  course text already are. On hover it thickens to 2 px, only on devices that hover and never on a
  disabled, blocked or busy control.
- A disabled or blocked button (`disabled` or `aria-disabled`) shows no underline and keeps its
  current disabled colour (owner). This applies to buttons only (the shared disabled and blocked
  rules select `button` elements only): a link never loses its underline. The one underlined link
  that is ever `aria-disabled` is a version name while the page saves; its colour does not change
  then, so its underline stays. A disabled version's name is still a working link and stays
  underlined too.
- A busy button (spinner, `aria-busy`) keeps its underline (owner) even while it is also disabled
  and faint, as the Delete of an unfinished import is; the shared disabled rule skips
  `[aria-busy="true"]`. The focus ring is unchanged.
- In "+ Add zone" and the other add buttons only the words are underlined, not the "+" (owner): an
  underlined "+" reads as a stray dash.

## Approaches

1. **Picked: one shared underline style, added place by place.** One app-wide style gives the look
   above. The grey ghost button has it built in, so all its uses change at once; Logout and Sign out
   turn it off. Each blue text button and in-page link gets the shared style and drops its own copy.
   Navigation never gets it, so nothing outside the lists above can change by accident.
2. **Make every link underlined by default, then switch navigation back off.** Fewer edits for
   links, but a navigation link nobody listed changes silently, and the text buttons still need
   edits one by one.
3. **Add the underline to each component's own style.** Smallest change today, but about 20
   separate copies drift apart again, and the next new text button misses it.

## How it is built

- One global class in `frontend/src/styles/` sets the line, its thickness and offset as separate
  properties (a scoped `text-decoration` shorthand would reset the thickness). It has a second form
  for a span inside a button, whose disabled, blocked and hover rules read the button's state.
- **Add buttons:** a child cannot cancel its parent's underline, so the underline sits on a span
  around the words, not on the button: `<span aria-hidden="true">+</span> <span class="…">Add
  zone</span>`.
- **Ghost Button:** `Button.svelte` puts the shared class on a ghost button's element. A new prop
  (not a new variant: a test checks Sign out's `data-variant`) removes it; the app header's Logout
  and the superuser panel's Sign out set it.
- **Old copies:** Svelte's scoped rules outrank a global class, so each underlined place removes
  every `text-decoration`, `text-decoration-thickness` and `text-underline-offset` declaration of
  its own, at rest, on hover and when disabled, including `text-decoration: none` (versions page
  names, the two teaching tables, run asset names, deadline links, the mini-project dialog's hover
  rule, both rules of the disabled-version banner's link). The rest of each rule (colour, cursor)
  stays, and so do the class names; a rule left empty is deleted. Both editor-heading rules
  (`text-decoration: none` at rest and the `underline` shorthand on hover) are narrowed to the
  course name, so Live preview gets the shared look. The global `a:hover { text-decoration:
  underline }` (base.css) outranks a single class and its shorthand resets the thickness, so the
  shared rule sets the 1 px thickness with a selector that beats `a:hover` at rest and on hover, and
  only its `@media (hover: hover)` rule for an enabled, not-busy control raises it to 2 px.
- Svelte 5 and plain CSS, no new dependencies.
- Nothing changes in course text, student answers or the project website (mathion.org) (owner):
  the site is a separate set of pages with its own link style.
- Each changed place keeps its focus ring, colour, size and spacing; only the underline is new.

## Checks

- Unit tests (jsdom has no component CSS) check that representative actions in each area carry the
  shared class and that navigation, Logout and Sign out do not.
- `frontend/src/tests/addGlyph.test.ts`: the text add buttons' cases move to the new markup and keep
  the check that the "+" is hidden from screen readers; the boxed + Add question and + Upload keep
  their old markup and cases; the two drag-and-drop card add buttons join the test.
  `BoardAnswers.svelte.test.ts` reads the `.board-add, .board-ask` rule by its exact selector, so
  that selector stays whole.
- `frontend/scripts/visual-refresh-gate.sh` (run with zsh) is updated: pins this change alters are
  rewritten, the new global rule joins its global-rule list, and new pins cover the shared rule
  (rest, hover, disabled) and the ghost Button.
- Browser pass in Chrome and the Safari engine on the quiz editor, the versions page (including a
  save), a run's tabs, the superuser panel and its setup steps, a dialog footer, the student course
  page and a 400 px student screen, at normal width and at 1400 px and wider (the app zooms to 115%
  there); then one Safari look by the owner.

## Left to the builder

The class and prop names, and the order in which places move onto the shared style.
