---
worth: later
where: frontend/src/components/runs/MiniProjectModal.svelte
added: 2026-11-25
---
# a refused mini-project date names the date but marks no field

The server's date refusals (422, a string detail joined by "; ") show only in the dialog's
banner: no deadline field is marked and focus stays on Save. Every 422 with a string detail
works this way today. Surfaced by the fix round's whole-branch review (2026-11-25), next to the
ruled "no up-front bullets for published mini-projects".

Open question that settles the value: do teachers on the beta miss which field to fix? If yes,
map the known messages ("Hard deadline …", "Resubmission deadline …", "Soft deadline …") to
their fields.
