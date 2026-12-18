---
worth: yes
added: 2026-12-18
---
# no deadline reminders and no teacher summary email

The April platform design (§7, lines 503-521) has an hourly job that sends reminder emails before a
mini-project deadline and before a resubmission is due, and a periodic summary email for teachers. None of
it exists: the only notification kinds are evaluation_received, run_enrolled, run_teacher_assigned,
mini_project_published and the two course-admin kinds, and the dispatcher loop only sends queued rows. The
phase 7b and 7c specs deferred these to "Phase 9"; the notifications spec never took them up.

Students see ONE deadline (D80/D81): a reminder goes before that deadline only, never a "hard deadline"
email. Found by the 2026-12-18 audit of the April design; the owner put it on the list for the beta.
