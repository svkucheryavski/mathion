---
worth: later
where: frontend/src/components/editor/quiz/board/BoardSettingsModal.svelte:45
added: 2026-12-14
---
# The four board dialogs copy the same dialog code

`BackgroundModal`, `ItemModal`, `ZonesModal` and `BoardSettingsModal` (all in
`frontend/src/components/editor/quiz/board/`) each repeat about 60 lines:
- the edit claim with its `waiting` getter and the release on destroy;
- `useModalAsk` and `asking`;
- `requestClose` (focus the open question, else ask `DISCARD_ASK`, then close);
- the Ctrl+S, Escape and `hold` key handling.

A shared helper would keep a future fix in one place instead of four. No user effect today: all four are
tested the same way. Kept as copies in the slice 3 plan, Task 5 ruling (2026-12-13), because the plan named
only two of the dialogs and the others were already reviewed. Worth deciding when a fifth dialog of this kind is
added, or when a fix has to be made in all four.
