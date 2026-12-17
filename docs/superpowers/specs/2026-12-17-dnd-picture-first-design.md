# Drag and drop card: the picture comes first

Short design. Owner's four points, 2026-12-17, after the Safari look at the card
(see 2026-12-16-dnd-card-picture-and-frames-design.md).

## Intent

A teacher builds a drag-and-drop question in a fixed order: the picture, then the zones
on it, then the items. The card should lead them through that order, and use one plain
word for the picture. Today zones can be drawn on an empty grey box, a removed picture
leaves zones floating in its old shape, and "background picture" reads as something
optional or decorative.

This also settles the cut-off button in a very wide or very tall empty box (questions 4
and 5 of the Safari look): an empty box without zones always has the normal shape.

## Approaches

- **Removing the zones with the picture.** Picked: the server does it in the same write
  that removes the picture, so one request either does all of it or none. Not picked:
  the page first deletes each zone, then the picture: several requests that can stop
  halfway and leave zones without a picture.
- **Where "Change picture" goes.** Picked: a small line under the picture. Not picked: a
  button on top of the picture (it hides zones) or keeping the line above the zones
  (the owner wants it gone).

## What changes

**1. Picture first.**
- With no picture, the card shows no "+ Add zone" and no "+ Add item". An empty Zones
  or Items frame says "Choose a picture first" instead of "None yet".
  "Arrange zones…" shows only when the question already has zones.
- With no picture, the hints "No zones yet" and "No items yet" are left out; the card
  shows "No picture yet". The other hints (an item that is a decoy, a very small zone,
  zones too close) stay.
- Zones and items that already exist without a picture (an Open edX import whose
  picture could not be brought over) keep their rows and can still be edited and
  deleted. In the zones dialog they can be moved and resized, but no new zone can be
  drawn there while there is no picture; the dialog's hint says "Choose a picture first
  to draw new zones."
- The server refuses a new zone or a new item while the question has no picture. The
  page offers adding only while it shows a picture, so such a request comes from a page
  that is out of date: the answer is the usual "changed elsewhere", and the page
  reloads the question as it does today.
- An open item or zones dialog whose reloaded question has no picture any more cannot
  save its new item or newly drawn zone: Save is off and the dialog says "The picture
  was removed meanwhile. Choose a picture first." Closing it drops that new item or
  zone. The same holds for an item someone else deleted meanwhile: today Save adds it
  back, but without a picture it says "This item was deleted meanwhile. Choose a picture
  first to add it back."
- Every zone write names the picture it was drawn on, by file name. When the
  question's picture has changed since (another tab removed it or chose another), the
  server answers "changed elsewhere" instead of placing the zones on a picture they
  were not drawn for. A zone write from a page opened before this change names no
  picture and is taken as today.
- When the picture under an open zones dialog changes after zones were drawn, Save
  sends nothing and says "The picture changed meanwhile. Check the zones and save
  again."; the next Save names the new picture. When the picture was removed instead,
  the dialog says the picture was removed (above), not this.

**2. Removing the picture removes its zones.**
- In a draft, removing the picture also removes every zone, and every item loses its
  zones. The items stay, as items with no zone. The server sets the shape back to the
  normal 800 × 600.
- The confirmation names the picture the question has now, which can differ from the
  one picked in the dialog when someone changed it meanwhile; that picture is what the
  removal names as the one it removes. The full file name is shown, breaking inside
  the name when it is long, so two long names cannot look alike. The confirmation also
  says what goes. With zones: "Remove the picture plan.png? Its 2 zones are removed
  too, and the items lose their zones." (one zone: "Its 1 zone is removed too").
  Without zones: "Remove the picture plan.png?"
- The removal names everything it removes as the page saw it when it asked: every
  zone whole (its key, place, size, name and description) and every item's zones.
  When another tab changed any of it since, the server answers "changed elsewhere",
  the page reloads, and the teacher is asked again with the new count. It never removes work the confirmation did not
  cover. Removing a picture that is already gone stays a no-op.
- After a refused removal the dialog shows the question as it is now (its current
  picture, description and list of course pictures), and a new "Remove picture" asks
  again with the new count. A picture or description the teacher picked in the dialog
  but did not save is dropped then; they had just asked to remove the picture.
- A removal from a page opened before this change names no zones. When the question
  has zones it is refused with "This page is out of date. Reload it to remove the
  picture.", so the old page cannot remove zones it never warned about.
- A page opened before this change has no Save-off rule: an add dialog open there when
  the picture goes gets "changed elsewhere" on each Save until the teacher reloads the
  page. Rare, and only right after the update.
- A zones dialog open in another tab when the picture goes gets "changed elsewhere" on
  its next save, like a zone deleted in another tab today: its unsaved edits to those
  zones are lost with the zones.
- Choosing a different picture keeps the zones, as today.
- A published question still cannot lose its picture, as today, and the refusal names
  the picture, not the zones (the picture check comes first).

**3. No Background line.**
- With no picture: the "Choose picture…" button in the box, as now. Read-only: the box
  shows "No picture yet" without the button.
- With a picture: one line right under the picture, `map.png · Change picture…`, and
  the picture's description under it. Read-only: the file name without the link.
- The right side starts with Zones.
- After the dialog closes, focus goes back to the control that opened it. When that
  control is gone, focus goes to the one that took its place: "Change picture…" after a
  picture was chosen, the box's "Choose picture…" after the picture was removed.

**4. "Picture", not "background picture".**
- Card: "No picture yet" (box and hint), "Change picture…", aria labels
  "Choose picture for question 2" and "Change picture of question 2".
- Dialog: title "Picture · question 2"; confirmation as in point 2.
- Server: "The picture of a published question cannot be removed, only replaced.",
  "needs a picture" (the publish check), "The picture must be a png, jpg, jpeg or gif
  course file.", and the import report: "… was imported without its picture (…)" and
  "A JPEG picture carries a rotation …".

## What stays

- The button inside the empty box, the frames with "None yet" while there is a
  picture, and the focus repairs of the last change.
- The course archive format and the internal names (`background`, `BackgroundModal`):
  old archives must still upload. The one place a person sees the name is an archive
  upload error that points at a field of the file (`board.background.file`); it keeps
  naming the field as it is in the file.
- Deleting the picture file from the course files does not remove zones: the box shows
  the picture's description, or "The picture map.png cannot be shown" when it has none.
  Uploading the file again under the same name brings the picture back.

## Not in this change

- After "changed elsewhere", the item and zones dialogs keep the teacher's old values,
  so a second Save can undo someone else's newer work (an item's text or zones, a
  zone's place). This is older than this change and needs two people or tabs on one
  question at once. Owner, 2026-12-17: a backlog item, not part of this change. The
  picture dialog is not part of that gap: it shows the question as it is now after a
  refused removal (point 2).

## Calls I made

- The server also refuses a new zone or item without a picture, so an old open tab
  cannot add one. Imports and archive uploads do not go through this check, so old
  questions still load.
- An empty box with no zones shows at 800 × 600 even when the stored shape is
  different (questions 4 and 5 today), so no data migration is needed. This covers the
  box's width on the card too, not only its shape.
- An empty Zones or Items frame says "Choose a picture first" while there is no
  picture, so the missing "+ Add" reads as a step to take, not a fault.
- An imported question with zones but no picture keeps its stored shape; its button
  can be cramped. Rare, and the zones would be wrong in any other shape.
- The v0.8.0 release note keeps "background picture": it describes that release.
- The picture a zone write names is its file name. A file deleted and uploaded again
  under the same name with other content still counts as the same picture. That gap is
  there today for every zone write; closing it needs file identities in the editor,
  which is a larger change.
- A new item or zone typed in a dialog while another tab removes the picture is lost
  when the dialog closes. Keeping it across choosing a picture would need the dialog to
  survive another dialog; two tabs racing like this is rare.
- Tests that need an old question with zones but no picture (the archive round trip)
  store that board directly, since the editor can no longer make one.
- Replaces the earlier calls "the tall thin box clips and scrolls" and the "move the
  button under the box" choice of this morning.
