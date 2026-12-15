---
worth: yes
where: frontend/src/lib/dnd/board.ts:73
added: 2026-12-15
---
# a zone label of only invisible characters reads as "Zone 1, " to students

The server stores a zone label made only of invisible characters such as a zero-width space
(`backend/mathion/dnd/board.py:71` has no blank check; only item text has one). The editor shows such a zone
as "1. no label" (`ZoneName.svelte`, `shownText`), but the student view only trims spaces, so the zone is named
"Zone 1, " plus an invisible character: a screen reader hears "Zone 1," and the board tag looks empty.
Fix: the student `zoneName` (and the board tag) treat such a label as no label, or the server stores it as
empty. Surfaced by the Opus review of the editor zone-number change; fix before the beta.
