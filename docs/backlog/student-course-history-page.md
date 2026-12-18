---
worth: yes
where: backend/mathion/api/student.py:148
added: 2026-12-18
---
# a student cannot reach their older enrolments

The April design (§4, line 347) keeps older enrolments reachable through a course history view. My
courses shows one row per course and my-version resolves only the newest; the backend still lets a student
read an inactive enrolment (content.py:44), but no screen leads there. Found by the 2026-12-18 audit;
owner: build before the beta.
