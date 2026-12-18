# Picture first in the drag-and-drop editor

A drag-and-drop question now starts from its picture. A new question shows an
empty picture box with a Choose picture… button, and zones and items can be
added once the board has a picture. The picture's file name and Change
picture… sit under the picture, and the editor calls it "picture" throughout.
Removing the picture also removes its zones; the items stay, and the editor
says what will go before it removes anything. The zone and item lists show
their frame even when they are empty.

Text actions such as Change picture…, + Add zone, + Add item and + Add block
are now underlined across the app, so they read as clickable.

Smaller changes:

- The board dialogs (item, zones, settings and picture) handle a picture
  removed or changed meanwhile. After a Save refused because the board changed
  elsewhere, an open dialog shows the latest values.
- A board without a picture, such as an Open edX import whose picture was
  missing, keeps a usable shape between 1:2 and 3:1 in the editor and in Live
  preview, so Choose picture… always fits.
- In Arrange zones, a note about typed numbers goes when the zone is moved or
  resized, and stays while it is still true.
- On a run's Roster tab, the Full name column takes about a third of the
  table, so a usual name fits on one line.
- After a failed Add question, the quiz editor puts the focus back in place.

The update has no database change.
