---
worth: yes
where: backend/mathion/olx/dnd.py:278
added: 2026-12-15
---
# Studio's generated drag-and-drop picture is not drawn at import

Studio's "Generate image automatically" option stores no picture file: `targetImg` is
`data:image/svg+xml,…` (a white picture with one box per zone, zones laid out in a grid). The import
brings such an exercise in without a background, with the line "Open edX drew it from the zones; Mathion
needs a picture file", and publishing then asks the teacher for a picture.

Drawing the same grid picture at import (a small own PNG writer, no new package) would let these
exercises publish without extra work. Found by the whole-branch Fable review of slice 4; the owner chose
the report line now and this item for later (2026-12-15). The colleague's course has no such exercise.
