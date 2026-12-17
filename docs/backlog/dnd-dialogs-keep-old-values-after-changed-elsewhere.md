---
worth: yes
where: frontend/src/components/editor/quiz/board/ItemModal.svelte:129
added: 2026-12-17
---
# DnD item and zones dialogs keep the author's old values after "changed elsewhere"

After a Save is refused as changed elsewhere, the item dialog reloads only its `loaded` snapshot
(`ItemModal.svelte:129`) and the zones dialog keeps every zone the author touched (`reloadZones`,
`ZonesModal.svelte:155-158`). The fields still show the author's values, so a second Save can undo
another tab's newer work: an item's text or zones, a zone's place or size.

Older than the picture-first change (2026-12-17); it needs two people or tabs on one question at
once. Owner, 2026-12-17: "Backlog it", recorded in the picture-first design's "Not in this change".
The picture dialog is not part of the gap: after a refused removal it shows the question as it is now.
