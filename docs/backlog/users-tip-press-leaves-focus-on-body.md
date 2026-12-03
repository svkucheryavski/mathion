---
worth: later
where: frontend/src/pages/superuser/SuperuserUsers.svelte
added: 2026-11-25
---
# a press on a Users role tip leaves keyboard focus on the page body

A press on an open role-chip tooltip (to select a name) takes focus from the chip; when the
tooltip closes, focus falls to `<body>`, so a keyboard user who had tabbed to the chip starts
over from the top. Same end state as before the beta-pass fix round, when the tooltip was not
focusable at all. Surfaced by the fix round's whole-branch review (2026-11-25).

Open question that settles the value: does the VoiceOver / keyboard pass on the beta show
anyone actually mixing a press on a tooltip with keyboard navigation? If yes, return focus to
the chip on close without re-opening its tooltip.
