---
worth: yes
where: backend/mathion/api/photos.py send_photo (the model to copy)
added: 2026-12-19
---
# read pages that check access and then list people can mix two moments

Read pages check the viewer's access, then load the people in separate READ COMMITTED queries. If access is removed and a new person added between those queries, the page can list someone the viewer never had the right to see, by name and, since profile photos, by photo address. The window is milliseconds; the photo route re-checks access and guards the image itself.

Pages that carry photos: student course page Teachers card (`my-teachers`), student mini-project page (already one snapshot, but the sign-in is not re-checked inside it), dashboard progress, grid, thread and drilldown, run roster GET, run teachers GET. The same race exists on lists without photos: the course enrolment list (`GET /api/courses/{id}/students`) and the course admins list.

Fix: one shared dependency that validates the session, starts a REPEATABLE READ snapshot (`database.begin_snapshot`) and re-checks the session row inside it, as `api/photos.py` `send_photo` does; one interleaving test per page. Found by Codex reviewing profile photos Task 4; the owner chose a backlog item over widening that task.
