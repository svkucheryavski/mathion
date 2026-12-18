---
worth: yes
where: backend/mathion/api/superuser_users.py:206
added: 2026-12-18
---
# only the superuser can disable an account

The April design (§3, line 208) lets admins disable accounts. Only the superuser panel can today. An
account is site-wide and may belong to other courses, so the design must say whose accounts a course admin
may disable (for example only students who are only in their own courses) and what that does to their
runs. Access rights: Codex checks the design before it is shown. Found by the 2026-12-18 audit; owner:
build before the beta.
