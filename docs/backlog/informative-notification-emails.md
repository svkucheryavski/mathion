---
worth: yes
where: backend/mathion/notifications/templates.py:64
added: 2026-12-18
---
# notification emails say too little and do not quote course names

Owner (2026-12-18): emails such as the enrolment and teacher emails should say more, for example "You
were enrolled in the course "COURSE_NAME" by TEACHER_NAME", and every course or run name should be in
quotation marks. Today the subjects carry the run title without quotes (`You've been enrolled in
{run.title}`, `You're teaching {run.title}`, `New evaluation in {run.title}`, `New mini-project in ...`,
`You are now the admin of {course.name}`) and the run emails never name the course or who did it. The
design must say who "by" is (the admin who added them, or the run's teachers) and keep the text plain.
