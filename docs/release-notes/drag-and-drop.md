# Drag-and-drop questions

A quiz can now have a fifth kind of question: drag and drop. The author adds a
background picture with a short description, draws zones on it and writes the
items, short texts that can hold formulas. Each item names the zones where it
is correct; an item with no zone is a decoy. An item can have a message when
right and a message when wrong. Board settings choose one item per zone or any
number, and whether zone labels and borders show. Zone labels are always read
aloud to screen-reader users, even when hidden.

Students drag the items onto the picture, or pick an item and then a zone with
a click or the keyboard. Each item placed in one of its correct zones earns a
point, and each decoy placed takes a point away; the score never goes below
zero.

The Open edX import brings Studio's drag-and-drop problems over as
drag-and-drop questions. An item that is a picture in Studio becomes a text
item with the picture's description, and the import report says so. A problem
that uses Studio's own generated background gets that picture drawn at import.

Smaller changes:

- In the quiz editor, a dialog clicked while an answer is saving opens after
  the save. If the save is refused because someone changed the quiz, the
  dialog does not open, and the question about the refusal gets the focus.
- Discarding an unfinished Open edX import keeps the draft when another admin
  has added a file to it.
- An Open edX page with a very long number reference keeps the rest of its
  text.

The update adds one database change for the new question type; `mathion
update` applies it.
