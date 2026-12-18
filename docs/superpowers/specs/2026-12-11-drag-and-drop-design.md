# Drag-and-drop questions — design

Status: rev 7 (2026-12-11), approved by the owner on 2026-12-11, section by section. The owner's decisions are marked *(owner)*. My calls are
marked *(my call)*, and the owner can correct them.

Review history:
- Rev 1 was reviewed by a builder check (nothing left), an Opus code review and a Fable review.
- Rev 2 folded in every finding, and the owner chose scoring rule A.
- Rev 2's second round found 0 Critical, with 1 Important (Opus) and 4 Important (Fable). Rev 3 folded
  those in, with every minor.
- Rev 3's third round found 0 Critical, with 2 Important (Opus) and 1 Important (Fable). Rev 4 folds those
  in, with every minor.
- Rev 4's fourth round found 0 Critical and 0 Important from both lanes. Rev 5 fixed its minors, and both
  lanes then reported no issues.
- Codex checked rev 5 in a clean copy of the code (3 Important, 1 Minor). Rev 6 folded those in. Opus and
  Fable found 0 Critical and 0 Important in rev 6. Rev 7 fixes their minors.

## Intent

A colleague of the owner wants to move to Mathion. Their Open edX course has drag-and-drop exercises, and
the OLX import skips them today ("component is not supported"). The owner wants Mathion to have the same
kind of question, made in Mathion's own editor, and wants the import to bring these exercises over *(owner)*.

The colleague's export is the reference. It has 9 exercises, all of the current Open edX type
(`drag-and-drop-v2`). Each has a background picture, 3 to 9 rectangular zones and 3 to 9 text items. Six of
the nine have a decoy item. Some items are correct in several zones. One exercise repeats an item four times
with the same zones. The export is private: it stays out of git (`.git/info/exclude`) and is never sent to
an outside service *(owner)*.

## Goals

- A fifth question type, **Drag and drop**, inside a quiz next to the other four *(owner)*.
- Students place text items on zones of a background picture. They drag with the mouse, or click an item
  and then a zone. The keyboard and screen readers use the second way.
- Authors make and change these questions in the quiz editor. The owner approved the mock on 2026-12-11; it
  is in `.superpowers/sdd/2026-12-11-dnd-feasibility/mock-editor.html` and holds the colleague's picture,
  so it stays local.
- The OLX import turns each `drag-and-drop-v2` component into a quiz holding one drag-and-drop question.
- The course archive carries the new type in full: every course that downloads uploads again (the owner's
  round-trip rule).

## Non-goals

- Open edX "standard mode" (a check on each drop, unlimited tries). These questions follow normal quiz
  rules *(owner)*.
- Open edX's grading. Mathion scores with rule A (below), and the import report says so *(owner)*.
- Pictures as items. The colleague's exercises use none. The import drops the picture and reports it; the
  picture's description becomes the item text (see the item rows under "OLX import"; owner, 2026-12-15).
- These Open edX settings: item colours, item widths, zone alignment, the "start" message,
  `displayBordersDragging` and `showanswer` *(my call)*. The old item `backgroundImage` is read like
  `imageURL` (whole-branch review, 2026-12-15).
- A special phone layout. Phones are not a target for this type *(owner)*. It must still work, and not break
  the page, at 400 px.
- Reordering zones or items in the editor. The approved mock has no reorder control *(my call)*.

## Anti-goals (a failure even if it technically works)

- A student can learn the correct zones before the reveal: from the page, the network data, or the order
  of the items.
- An imported exercise looks right but scores differently from what the zones and items say. For example,
  an item silently turns into a decoy.
- A student loses the background picture, for example after a publish or a file upload.
- A course with drag-and-drop questions downloads but does not upload again.
- One board Save silently undoes another, including from the same author's second tab, or a retried Save
  makes a zone or item twice. (The question text and explanation keep today's rule, as for the other
  types.)
- The other four question types behave differently after this change.

## Approaches considered

- **A. One structured field on the question (chosen, *my call*, owner agreed 2026-12-11).** A new JSON
  column `board` on `questions` holds the picture, the zones, the items and the settings. Student answers
  are already JSON (`user_item_states.last_answers`). This needs one added column and the least new code,
  and the archive gets one new field.
- **B. Two new tables for zones and items**, like `answer_options`. Edits are finer-grained, but there is
  about twice the code, plus new places where co-admins' writes must be kept in order. Rejected.
- **C. A separate item type, not a question.** It would copy attempts, the reveal and the dashboard scoring,
  and it goes against "a question inside a quiz". Rejected.

## The board

`questions.board`: SQLAlchemy `JSON` (Postgres `json`), the same as `last_answers`. It is nullable, and set
(never null) exactly when `type == "drag_and_drop"`. `questions.type` is `String(20)`, and
`"drag_and_drop"` fits it.

```
{
  "frame": {"width": 424, "height": 445},
  "background": {"file": "<course file name>", "description": "<for screen readers>"} | null,
  "zones": [{"key": "zab12cd34", "label": "…", "description": "…",
             "x": 236, "y": 0, "w": 3420, "h": 2247}],
  "items": [{"key": "iq9w8e7r6", "text": "…", "text_html": "…", "zones": ["zab12cd34"],
             "right": "…", "right_html": "…", "wrong": "…", "wrong_html": "…"}],
  "one_per_zone": true,
  "show_labels": true,
  "show_borders": true
}
```

- **New question:**
  - background null;
  - frame 800 × 600 (a plain 4:3 box);
  - no zones and no items;
  - `one_per_zone` false;
  - both `show_` settings true *(my call)*.
- **Frame:** the board's shape in pixels. **The server owns it**; it never takes it from the client.
  - With a background, the frame is the picture's size, read from the stored file's header (PNG, JPEG,
    GIF; own small code next to `png_check.py`).
  - The server reads it again and overwrites the frame wherever a board meets its file:
    - a board write;
    - `_render_block` at publish;
    - version copy;
    - archive upload;
    - OLX apply;
    - an upload that re-links a file name. Today `rebuild_version_references` runs before the new bytes are
      written (`assets.py`), so the frame refresh runs after the file is written and renamed, still under
      `lock_draft` and before the commit.
  - A picture replaced by one of another size therefore never blocks a Save or a download; the board just
    takes the new shape.
  - Without a background, the frame stays as it was: 800 × 600 for a new question, or the zones' outer
    extent for an import whose picture is missing. Without a picture, an extreme frame shows between
    1:2 and 3:1, and a board with no zone shows 4:3 (on the card, in Arrange zones and in Live preview;
    a published question always has a picture), so "No picture yet" and Choose picture… always fit;
    the stored frame does not change.
  - **A missing file or an unreadable header** (Mathion accepts image files by extension only) refuses
    only a board write that picks a new background: 422 "this picture cannot be read". (A published
    block's publish check is separate; see Publishing.) At every other place listed above, the board
    keeps its current frame (for an archive upload, the frame the archive carries), and nothing is refused.
  - A header giving a zero width or height counts as unreadable. A frame made from the zones' extent is
    rounded to whole pixels and is at least 1 × 1. So every stored frame is two positive whole numbers.
  - Zones are percentages, so a new picture with another shape stretches them, and the author rearranges.
- **Picture rotation:** board pictures are drawn with `image-orientation: none` in the editor and the
  student view, so what shows matches the header's size. A JPEG with an EXIF rotation shows unrotated. The
  editor shows it the same way, so the author sees it, and the import reports it *(my call)*.
- **Background file:** must be a png, jpg, jpeg or gif course file of the version. Anything else is refused
  (422). The file-type and file-exists checks run only on a write that changes the background, so a
  missing file never blocks other Saves in a draft block.
- **Keys** *(my call)*:
  - A key is `z` or `i` followed by 8 characters from `[a-z0-9]`, made at random.
  - The editor makes the key of a new zone or item in the browser, before the first Save, so a retried Save
    is recognised (see Saving). The server checks the pattern and refuses a key that appears twice in one
    board (422).
  - Item `zones` must name zone keys of the same board, with no duplicates.
  - The archive upload and version copy check only the shape, uniqueness and internal references of keys,
    since they write new questions.
  - A board write must carry a key for every zone and item (422 otherwise). Only the editor and the OLX
    converter make keys; the archive and version copy keep theirs.
  - Keys never change, so stored answers stay readable after edits.
- **Deleting a zone** (draft blocks only): the server also removes its key from every item's `zones`. The
  delete confirmation names the items that then become decoys.
- **Geometry:**
  - `x`, `y`, `w` and `h` are whole numbers in hundredths of a percent of the frame (0–10000), so no float
    noise reaches comparisons or round trips.
  - Every incoming value is rounded to a whole number. Then `x` and `y` are clamped to 0–9900, and `w` to
    100…(10000 − x), `h` to 100…(10000 − y). So every zone is at least 1 % and lies inside the picture.
  - The frontend converts to and from percentages for display and the editor's fields.
  - Zones may overlap; one of the colleague's exercises has overlapping zones.
- **Text:**
  - Item text and the two messages use the answer-option rules: `render_option_text`, which gives escaped
    text with code spans and inline math, and no other Markdown.
  - The HTML is kept beside the source, as options do. `_render_block` renders it again at publish, as it
    does for options.
  - Messages are optional. An item whose `zones` is empty is a **decoy**.
- **Labels and descriptions** (zones and picture) are plain text, not Markdown: shown and spoken as typed.
- **Labels:** optional, 0 to 200 characters. A zone's spoken and shown name always starts with its number:
  "Zone 3", or "Zone 3, <label>" *(my call)*.
- **Limits** *(my call)*:
  - at most 30 zones and 40 items;
  - item text up to 500 characters, as for options;
  - messages up to 1000 characters;
  - zone descriptions up to 500 characters;
  - the picture description up to 1000 characters.
- **Order:** zones and items keep the author's (or the import's) order, and zones are numbered in that
  order. A published block cannot change it, and there is no reorder control.

## The background picture's file link

A student can get a course file only while something links to it (`asset_refs.py`
`student_may_get`), and the file list blocks deleting a linked file. Today a question's links come only
from its text and explanation, and these places rebuild them from that alone:
- `questions.py` (create and edit)
- `versions.py` `_render_block` (every publish)
- `version_clone.py`
- `archive/importing.py`
- `olx/apply.py`
- `asset_refs.py` `rebuild_version_references` (every file upload)

**Rule:** a question's files are the names in its text and explanation, plus `board.background.file`. One
helper computes them, and every place above uses it. This mirrors how app scripts were handled
(`items.py`, `versions.py`). A board write syncs the links whenever the background changes, not only on text
edits.

The same rule extends to:
- `version_clone.py` `collect_referenced_filenames` (the copy preflight, and the archive download's
  dangling-file check)
- `archive/importing.py` `_linked`
- `olx/convert.py` `linked_assets`, together with its "uploaded … but is not linked from any page" note

**Tests:** a student still gets the picture after a question text edit, a block publish, a file upload, a
version copy, an archive upload and an OLX build.

## Scoring *(owner: rule A)*

- **Answer:** a JSON object `{item_key: zone_key}`. Items left in the list are absent.
- **Points**, the same idea as Mathion's multiple choice:
  - a real item placed in one of its zones: +1;
  - a real item placed elsewhere, or left out: 0;
  - a decoy placed anywhere: −1;
  - the question's score never goes below 0.
  - The maximum is the number of real items. An empty answer scores 0.
- **Malformed answers** score 0 for the question, as malformed choice answers do. Malformed means:
  - not an object;
  - more entries than items;
  - an unknown item or zone key;
  - two items in one zone when `one_per_zone` is set.

  `QuizSubmitRequest.answers` widens to `list[int] | str | dict[str, str]`. A shape outside that, such as a
  number inside the object, gets the existing 422 for the whole submit. That is accepted.
- **Submit:** the student's page allows Submit once at least one item of each drag-and-drop question is
  placed (`stores/quizDrafts.svelte.ts` `holdsAnswers`). The server needs no such rule, because an empty
  answer scores 0.
- **Teacher dashboard:** the sequence maximum counts a drag-and-drop question's real items, meaning items
  with a non-empty `zones`. The count comes from `json_array_elements` over `board->'items'` in the query.
- **A changed answer key in a published block** can turn a real item into a decoy and change the maximum.
  Stored scores keep their old total and the dashboard uses the new one, exactly as when a multiple-choice
  option's correctness changes today. That is accepted.
- **Accepted:** the score after each attempt tells how many items are right, as it does for multiple
  choice.

## Student view (approved 2026-12-11)

- **Layout:**
  - The question text, then the board: the picture scaled to the quiz width, in a box with the frame's
    width-to-height ratio, so the zones sit right even before the picture loads.
  - The zones lie on top of the picture, and the list of items follows below.
  - Labels and borders show according to `show_labels` and `show_borders`.
  - If the picture fails to load, its description shows inside the box, and the zones still work.
- **Item order for students:** sorted by key. Keys are random, so this is a fixed shuffle that never shows
  the author's order *(my call)*. The editor keeps the author's order.
- **Placed items:** shown as chips centred in their zone. Text wraps, and a chip may overflow a small zone.
  Several items in one zone stack top to bottom.
- **Targeting** (drag and click alike):
  - The target zone is found from the pointer position against the zone rectangles, never from what
    element is under the pointer, so chips never block a zone.
  - Where zones overlap, the smallest zone under the pointer wins (ties go to the later one). A zone covered
    by a bigger one can still be reached.
- **Mouse and touch:**
  - A drag released outside every zone, or on the list, puts the item back in the list.
  - Pointer events, no library; `touch-action: none` on items; `pointercancel` puts the item back where it
    was.
  - A press that moves less than 5 px is a click, not a drag.
  - While dragging near the window's top or bottom edge, the page scrolls.
- **Click then click:**
  - When nothing is picked up, clicking an item or a placed chip picks it up, and it is marked as picked up.
  - When an item is picked up:
    - clicking the picked item or chip itself cancels; this comes first;
    - a click on the board places it in the zone under the pointer, even when the click lands on another
      chip;
    - a click on the board outside every zone does nothing, and the item stays picked up;
    - a click on the list puts it back.
- **Keyboard** (based on the XBlock's own model):
  - Items and placed chips are buttons. Tab reaches the items and chips, then the "Submit" area. Zones are
    not Tab stops until an item is picked up, but screen readers can still read them.
  - Enter or Space picks up an item. A live region says "<item> picked up; choose a zone; Esc cancels", and
    focus moves to zone 1.
  - Tab, Shift+Tab or the arrow keys move through the zones in number order, then a final "Back to the list"
    target. Moving past that wraps to zone 1.
  - Enter or Space places the item; Esc cancels and returns focus to the item.
  - After a drop, focus goes to the placed chip, which can be picked up again.
  - Each zone is spoken as "Zone N, <label>, <description>, holds: <items>".
  - A polite live region says "<item> placed on zone N" and, when `one_per_zone` sends an item back,
    "<item> moved back to the list".
- **Full zone:** with `one_per_zone`, placing on a full zone sends the item already there back to the list.
- **Students receive** only:
  - the frame;
  - the picture's address and description;
  - each zone's key, number, label, description and geometry;
  - each item's key and text HTML, in the student order;
  - the three settings.

  The student board is built from this list of allowed fields, never by removing fields. Item `zones`,
  messages and the author's order are never sent.
- **Labels are always sent**, even when `show_labels` is off, because screen readers need them. The
  settings dialog says so ("labels are read aloud even when hidden"), so authors do not put answers in
  labels.
- **After Submit:** normal rules. The student sees the score and can try again while attempts remain. The
  last answer is shown locked until Try again (D89). Try again clears the placements, as it clears answers
  for the other types, and focus goes to the first item *(my call)*.
- **Stored answers with unknown keys** (after a draft edit, an unpublish, or in preview state) are
  ignored: the D89 view and the reveal show only known keys. The preview's `answersStillFit`
  (`lib/preview/coldLoad.ts`) drops a drag-and-drop answer whose keys no longer fit.
- **With the answers** (after the last attempt; `/reveal`, and the preview's reveal). The states follow
  rule A *(my call)*:

  | Item | Mark | Shows |
  |---|---|---|
  | real, placed right | ✓ right | its right message |
  | real, placed wrong | ✗ wrong | its wrong message, and the zones it belongs in |
  | real, left out | "left out" | the zones it belongs in |
  | decoy, left out | neutral, "decoy: belongs nowhere" | nothing more |
  | decoy, placed | ✗ wrong, "decoy: costs one point" | its wrong message |

  - Zone numbers and borders show in the reveal whatever the settings.
  - The marks use words and icons, not colour alone. The explanation follows.
  - `QuestionReveal` gets the answer key for drag and drop (each item's zones and messages), and its
    `student_answer` widens to the object. The preview's backend reveal has no answer, but the preview
    page puts in the tab's saved answer (`lib/preview/previewSource.ts`). So the preview shows the saved
    placements when there are any, and the key alone otherwise.

## Editor (mock approved 2026-12-11)

- **New question:** the "+ Add question" type picker gets a fifth tile, "Drag and drop".
- **The question card** keeps the usual parts: question text ✎, explanation ✎, move and delete. It adds:
  - a small preview with numbered zones, in the frame's shape;
  - "Background: <file> · Change", which opens the version's pictures with "Upload new picture", plus the
    picture's description;
  - **Arrange zones…**, a dialog with the large picture (or the empty frame):
    - Drag on an empty spot to draw a zone. Drag a zone to move it, and drag its corner to resize it.
    - A panel shows the selected zone's number, label, description, and left, top, width and height in %
      as fields. This is the keyboard way, and also used for fine-tuning.
    - "+ Add zone" on the card opens this dialog with a new 20 % × 15 % zone in the middle, selected. New
      zones have an empty label.
  - a **Zones** list ("Zone N", label, description), each row with ✎ (opens Arrange zones with that zone
    selected) and 🗑;
  - an **Items** list in the author's order ("text → zone numbers", or "decoy"), each row with ✎ and 🗑,
    and "+ Add item". The item dialog has the text, the correct zones as checkboxes (none = decoy), and the
    right and wrong messages;
  - a **settings line** with ✎: items per zone (One or Any number), show zone labels, show zone borders,
    with the note about labels being read aloud.
- **Hints**, in the quiz editor's existing hint style, information only:
  - "No background picture yet", "No zones yet", "No items yet", "Every item is a decoy";
  - "Zone N is very small" (under 3 %);
  - "Zone N has almost the same centre as Zone M" (centres under 5 % apart on both axes, so placed items would cover each other; one line per zone; owner's rule from the slice 2 pass);
  - "Items with the same text go to different zones" (a student who swaps them loses points);
  - "With one item per zone, not every item can get its own zone".
- **Saving** *(my call)*:
  - Each Save sends only its own part, together with **that part as the dialog loaded it** ("before"):
    - Arrange zones sends the zones;
    - an item dialog sends that one item;
    - the settings dialog sends the settings;
    - Change sends the background;
    - 🗑 sends one delete.
  - The background part is the file together with its description, edited in one Background dialog that
    Change opens.
  - **Arrange zones merges by key:** a listed key the board has updates that zone, and a listed key it lacks
    is a new zone. A stored zone the list does not name stays as it is. Only 🗑 deletes a zone. The stored
    zone order is kept, new zones go last, and the list's own order is ignored.
  - An item dialog that names a zone deleted meanwhile gets 422 "zone no longer exists", and the card
    reloads the board.
  - The server takes `lock_draft`, then the question row (`SELECT … FOR UPDATE`), and re-reads the stored
    board. Then:
    - **Same part already saved** (the stored part equals the one sent): nothing changes, and the Save
      answers as a success. This makes a retried Save harmless, even if the first one was still running.
    - **Stale** (the stored part differs from "before"): refused with 409 "changed elsewhere". The card
      reloads the board. This holds for the same author too, because the stamp ignores the author's own
      writes (`change_marks.py`).
      After this reload, or the reload after a 422 "zone no longer exists", an open dialog shows the
      stored value of whatever changed since it opened or last reloaded: an item's text, zones or
      messages, a whole zone (a new one too), a setting, the picture or its description. It shows the
      stored value too of what a Save of this dialog that failed tried to change, as that Save may have
      been stored after all; the dialog never guesses which. The author's other edits stay, as do the
      author's new zones that are not stored and the fields of an item deleted elsewhere (if it then comes
      back, it shows all it has stored). A picture
      removed is shown as no picture and no description; a chosen picture found deleted when the file
      list is read again, or left unlisted when that read fails, gives way to the stored one; while that
      list loads, Save waits ("Wait for the pictures to load"). The message is "This board changed meanwhile,
      maybe by your own earlier Save. It now shows the latest; check your change and save again." A
      refused 🗑 says "Not deleted: this board changed meanwhile, maybe by your own earlier Save. It now
      shows the latest; check it and delete again." A refused Remove picture says "Not removed: …; check it
      and remove the picture again."
    - **Otherwise** the part is merged into the board. The whole board is validated and saved.
  - **What is compared:** the sent part and "before" are first normalised as any incoming value is
    (rounding, clamping). The `_html` fields and the frame are never compared.
  - For a new zone or item, "before" is empty. Its browser-made key makes a retry the "same part already
    saved" case, never a second copy.
  - For Arrange zones, the part compared is the whole stored zone list. The key merge therefore applies only
    when nothing changed elsewhere.
  - For 🗑 of an item, "before" is the item as the card showed it. For 🗑 of a zone, it is the zone plus the
    keys of the items that would become decoys (the ones its confirmation listed); if the stored board gives
    another set, 409. A key already gone answers as a success.
  - Every board write, the no-op included, answers with the whole board, and the card takes it. A card
    sends one Save at a time.
  - **Accepted:**
    - a create retried after another tab has already deleted that new zone or item brings it back;
    - after "Keep mine" or "Delete anyway" on a refused stamp, the Save still goes through the "before"
      check, so if the same part was changed it is refused (409) and the board reloads; the dialog then
      shows the other change, even after "Keep mine".
  - A board write must carry `X-Mathion-Base`. Without it the server answers 400.
  - A refused stamp gets the usual "changed elsewhere" handling.
- Authoring is laptop-only, as everywhere in Mathion.

## Publishing and published blocks

- **Publish check** (`versions.py`, beside the other types). A drag-and-drop question needs:
  - a background whose file exists in the version (an Asset row, not just a name);
  - at least one zone;
  - at least one real item;
  - with `one_per_zone`, a way to give every real item its own correct zone (a small matching, at most
    40 × 30).
- **In a published block** you can change, as for answer options today:
  - the question text and explanation;
  - the picture and its description (but not remove it);
  - zone labels, descriptions and geometry;
  - item texts and messages;
  - which zones are correct;
  - `show_labels` and `show_borders`.

  Adding or deleting zones or items, changing their order, and changing `one_per_zone` work only in draft
  blocks. The server compares the merged board with the stored one to enforce this. Every board write in a
  published block must still pass the publish check, or it is refused with 422. So after a forced delete of
  its picture, a published question must get a new picture before any other Save, and that 422 names the
  missing picture.
- **A forced file delete** (API only) can still remove a published picture. Students then see the
  description in the board's box, as when the picture fails to load.

## OLX import

Each `drag-and-drop-v2` component in a unit becomes a quiz item with one drag-and-drop question, placed in
the unit's order like a `problem`.

**Picture size:** the converter stays pure.
- **At check:** the browser reads width and height from each png/jpg/gif header when it reads the export
  (as `lib/pngCheck.ts` reads PNGs). It sends them on that file's `StaticEntry`, and the converter turns
  pixel zones into percentages of that size.
- **At build:** before calling the converter, the server lists the draft's files (name and file row). The
  converter asks for a picture by its target name, and only then is that file's png/jpg/jpeg/gif header read
  (once, then kept); a file no board asks for is never read. So the build never trusts the browser's numbers
  and never refuses over a difference. Under the draft lock, apply checks each picture a board read (same
  file row, same size and rotation) and each picture a board found missing (still missing). The build's report
  lines may differ from the check's only if a file changed in between. The frame is read again at apply
  anyway.
- A file that is in the draft but whose header cannot be read counts as a missing picture (below). A linked
  file not in the draft at all refuses the build (see Build).
- The browser's and the server's header readers are tested on the same set of pictures, so check and build
  agree.

| Open edX | Mathion |
|---|---|
| `display_name` | item title (same rules as problems) |
| `question_text` (HTML) | question text, through `html_to_markdown`. If empty: "Place the items on the picture." |
| `data.explanation` (HTML), then `data.feedback.finish` | explanation, joined in that order. `finish` is dropped when it is the XBlock's default ("Good work! You have completed this drag and drop problem."); any other `finish` is kept, with a report line |
| `data.targetImg` | background file, matched with the existing static-link matching (`links.py`; "_" for space works) |
| `data.targetImgDescription` | picture description, kept as written: Open edX used it as alt text, so it is never read as HTML; only control characters are removed and spaces joined (owner, 2026-12-15). Over the limit: cut, with a report line |
| zone `uid` (older data: `title`) | key lookup during the import only; the board gets new random keys |
| zone `title` (HTML), `description` (shown as written) | label as plain text (`text_only`, no escaping); description kept as written, like the picture description (owner, 2026-12-15). An empty title stays empty. A label or description over its limit is cut, with a report line |
| zone `x`, `y`, `width`, `height` (pixels, numbers or strings) | geometry in hundredths of a percent of the picture size. A zone past the edge is clamped inside the picture (at least 1 % in each direction) and reported; a zone is never dropped |
| item `displayName` | item text, through the choice-text converter, except that `<sub>`/`<sup>` become inline math, as the page converter does. Other formatting, links and pictures in item texts and messages are dropped, with a once-line (see below) |
| item `imageURL` (older data: `backgroundImage`), `imageDescription` | the picture is dropped; its description becomes the item text, or the name when it is blank. The description is read as Open edX showed it in the picture's alt attribute: character references such as `&amp;` are decoded, tags stay as text, line breaks become spaces. A `"` is kept, though in Open edX it cut the alt text short *(my call)*. As an item text it can still hold a `\(…\)` formula *(my call: the author meant one; Open edX never showed this text on screen)*. An older field (`backgroundImage`, `size`) of the wrong type is ignored; the current fields of the wrong type still skip the exercise as unreadable |
| item `zones` (`null` = absent), or the older `zone` (a zone title; `"none"` = decoy) | correct zones; `zones` wins when present; empty = decoy |
| item `feedback.correct` / `.incorrect` | right / wrong message, through the choice-text converter |
| `max_items_per_zone` 1 / null, 0, absent or unreadable | One / Any number. A value above 1 becomes Any number, with a report line |
| `data.displayLabels`, `data.displayBorders` (absent = false) | `show_labels`, `show_borders` |

- **Never a silent decoy.** These skip the whole component, with a report line:
  - an item whose zone reference cannot be resolved;
  - two zones with the same `uid` (or, in older data, the same title);
  - a zone whose numbers cannot be read;
  - an absent `data`, where the XBlock shows its built-in demo.

  None of these ever turns an item into a decoy.
- **Over the limits:** a component with more than 30 zones or 40 items, or with an item text or message over
  its limit, is skipped and reported, never cut. Labels and descriptions are cut, because they do not affect
  scoring.
- **Missing picture:** an empty `targetImg`, an outside web address, a file not in the export, a file
  skipped for its type, size or emptiness (also when linked by its full old-site address), a header that
  cannot be read, or a `data:` address. Studio's "Generate image automatically" stores
  `data:image/svg+xml`; its line says Open edX drew the picture from the zones (drawing it at import is a
  backlog item). A picture the browser could not read is dropped at build too when it is not in the draft (its upload
  failed); one that did reach the draft is read there.
  In each case:
  - the question still imports with background null, and the report says so;
  - the frame is the zones' outer extent, and the report asks the author to check the zone positions;
  - publishing then asks for a picture;
  - the report lines are worded for drag-and-drop pictures, not pages.
- **Build:** backgrounds join `linked_assets`. A linked background missing from the draft at build refuses
  the build, exactly as a page's missing picture does today (`olx/apply.py`). A background that changes in the
  draft while the build runs (added, replaced, deleted) also refuses it, so zones are never placed on a picture
  they were not made for (2026-12-15). This includes a picture that was absent when the boards were made
  and arrives before the build finishes.
- **Reported once per import** (each line only when it applies):
  - the exercises now check on Submit, with the course's attempts; in Open edX they had a check per drop;
  - exercises in assessment mode now use the course's attempts instead of their own (owner, 2026-12-15);
  - scoring follows Mathion's rule: a placed decoy costs a point, and the maximum counts only items that
    have a zone (in Open edX a decoy left out earned a point);
  - the start message, item colours and widths were not imported (also the old `size.width`, when
    `widthPercent` is absent and Open edX's `parseInt` read it as a number above 0);
  - formatting, links and pictures in zone labels, item texts and messages were dropped (in labels also
    `<sub>`/`<sup>`, since labels cannot hold formulas; a `style` on a plain tag and a script inside a script
    count as formatting);
  - zone labels are read aloud even when hidden (when some imported exercise hides labels);
  - with one item per zone, not every item can get its own zone, so publishing will ask for a fix;
  - items with the same text go to different zones;
  - a JPEG background carries a rotation and shows unrotated; check the zone positions, since Open edX
    showed it rotated;
  - an item picture was dropped and the picture's description became the item text, since Open edX showed
    it as the picture's alt text; if it is empty the item's name is used, and if that is empty too, the
    component is skipped and reported (owner, 2026-12-15);
  - `weight` is not used (only when it is not 1).
- **Attempts:** one attempts value per course version, as for problems. An exercise's own `max_attempts` gets
  no line of its own: Open edX used it only in assessment mode, which has its own line (2026-12-15).
- **Odd data:** a component whose `data` cannot be read is skipped and reported, as an unknown problem type
  is today.

## Course archive

- `ArchiveQuestion` gets `board`, defaulting to `None` so that format 1 and 2 documents still read.
  - The board travels without its `_html` fields, which are rendered again on upload.
  - It always carries `frame`. On upload the server overwrites it from the background's header when that
    reads, and keeps the carried frame otherwise (no background, or an unreadable header).

  So a replaced picture can never make an archive disagree with itself.
- **Upload checks:**
  - `QUESTION_TYPES` gains the type;
  - `board` is null for the other types;
  - a drag-and-drop question has no `options` and has a `board`;
  - the board passes the draft API's checks of shape, limits, key pattern, uniqueness and internal
    references, nothing stricter, because Download runs the upload check on its own document;
  - the background file is among the archive's files and is a png, jpg, jpeg or gif;
  - `frame` is two positive whole numbers.
- **Format:** `FORMAT` goes to 3. Upload still reads formats 1 and 2. Every new download is format 3, so an
  older Mathion refuses all new archives with its existing "newer format" message. That is accepted: the
  colleague and the owner use the same server.
- **Round-trip test:** a version with drag-and-drop questions downloads and uploads to an equal board. The
  version covers:
  - decoys;
  - several zones per item;
  - overlap;
  - `one_per_zone` both ways;
  - no picture, with an imported frame;
  - a picture replaced by one of another size;
  - a picture whose header cannot be read.

## Everything else that reads questions

Backend:
- `schemas.py`: `QuestionCreate.type`, `QuestionResponse` (gains `board`), `QuizSubmitRequest`,
  `QuestionReveal`
- `quiz.py` `evaluate_question`
- `api/questions.py` (create, board writes, published-block rules)
- `api/quiz.py` submit and reveal
- `api/preview.py`
- `api/content.py` `_serialize_item` (the student board)
- `api/dashboard.py`
- `api/versions.py` (publish check, `_render_block`)
- `api/version_clone.py` (copies `board` with its keys)
- `api/asset_refs.py`, `api/assets.py` (the frame on re-link)
- `archive/format.py`, `export.py`, `importing.py`
- `olx/quiz.py` `PlanQuestion`, `olx/convert.py`, `olx/apply.py`, `olx/bundle.py` `StaticEntry`,
  `api/olx_import.py` (sizes at build)

Frontend:
- `lib/types.ts`
- `lib/quizAuthoring.ts` `QuestionType`
- `lib/quizFormat.ts` (label, hints)
- `lib/studentSource.ts`
- `lib/preview/coldLoad.ts`, `lib/preview/previewSource.ts` (its `drawable` check)
- `stores/quizDrafts.svelte.ts`
- `stores/currentCourse.svelte.ts`
- `components/items/QuizItem.svelte`: answer shapes, and the `checkExhaustive` switch, which throws on an
  unknown type
- `components/editor/QuestionTypePicker.svelte`, `NewQuestionModal.svelte`, `QuestionCard.svelte`,
  `QuizBody.svelte`
- `lib/olx/readExport.ts` (picture sizes at check)

## Constraints

- No new Python or JavaScript packages. Svelte 5 only.
- Postgres migration: one nullable JSON column. It touches no existing rows.
- The 115 % large-screen zoom: the picture, the zones and the pointer maths must agree under
  `--app-zoom`. Measure pointer positions against the board box's on-screen rectangle.
- Accessibility follows the existing quiz: focus rings, live-region messages, and no colour-only right or
  wrong marks. VoiceOver checks wait for the beta VoiceOver pass.
- The colleague's export never goes into git, the test fixtures or an outside service. Test fixtures are
  made up.

## Tests the owner should be able to rely on

- **Scoring:**
  - rule A: a right item, a wrong item, a decoy placed, the floor at 0, an empty answer;
  - several correct zones;
  - malformed answers;
  - a full zone with `one_per_zone`.
- **No early leak:** student content and submit responses never include item zones, messages or the
  author's order.
- **The picture link:** survives a text edit, a publish, a file upload, a version copy, an archive upload
  and an OLX build.
- **The frame:** follows a picture deleted and uploaded again with another size (read after the new bytes
  are written), shows right at once to students, survives an archive round trip, and never blocks a Save or
  a download.
- **Saves:**
  - two different dialogs saved from two stale tabs both keep their work;
  - the same item, or the zones, saved from two tabs: the second Save is refused (409), even for the same
    author;
  - a stale Arrange zones Save is refused (409); a zone added in another tab stays, and its items keep
    their correct zones;
  - a new zone or item whose Save is retried while the first is still running exists once;
  - a zone 🗑 is refused (409) when another tab changed which items would become decoys.
- **Published blocks:** refused changes (add or delete a zone or item, order, `one_per_zone`, removing the
  picture, all decoys) and allowed changes.
- **Import:** a made-up `drag-and-drop-v2` fixture covering:
  - pixels past the edge;
  - a decoy;
  - the older `zone` form and `"none"`;
  - an unresolvable reference and duplicate zone ids (both skipped);
  - a missing picture;
  - an item picture;
  - the default `finish` text.
- **Archive:** the round trip above.
- **Browser pass** in Chrome and Safari:
  - drag, click then click (including on a chip), and the keyboard model;
  - a full zone, overlap (the small zone inside a big one), scrolling while dragging;
  - Try again, and the reveal's five states;
  - the 115 % zoom.

## Slices

1. **Backend:** column, validation, keys, frame, scoring, API, file links, publish rules, content and
   reveal, dashboard, archive, version copy, preview.
2. **Student view.**
3. **Editor.**
4. **OLX import.**

Each slice gets the usual per-task review loop and its own merge. No release goes out between slice 1 and
slice 3. The student page's `checkExhaustive` throws on an unknown type, and authors cannot make the type
before the editor exists.

## Left to the builder

- The API shape for board writes: the parts listed under Saving, as fields of `PATCH /api/questions/{id}` or
  as their own routes.
- The exact component split in the frontend, and how the item list wraps under the picture.
- The wording of hints and report lines, in the plain style of the existing ones.
