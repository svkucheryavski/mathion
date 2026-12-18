---
worth: yes
where: frontend/src/pages/VersionsPage.svelte:288
added: 2026-12-18
---
# the disable-version confirm shows no counts

The April design (§2, line 59) confirms before disabling a version with the number of students, teachers
and active runs affected. The confirm asks only "Disable version N?". The backend already refuses while a
published run has not ended (versions.py:574-592), so the counts are about ended runs and their students.
Found by the 2026-12-18 audit; owner: build before the beta.
