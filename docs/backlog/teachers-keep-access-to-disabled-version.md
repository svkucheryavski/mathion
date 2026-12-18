---
worth: later
where: backend/mathion/api/dashboard.py:233
added: 2026-12-18
---
# teachers keep their run pages on a disabled version

The April design (§2, "Access lockout") says disabling a version suspends students, teachers and run
operations. Today only students lose access. Teachers of its runs keep the run dashboard, grading and
mini-project review; a disabled version only stops them from adding students, publishing or extending a
run. The run's Progress tab only adds the note "Coverage data reflects last-known state."

Found while building the disable confirm's counts (2026-12-18). The owner chose a students-only confirm
for now ("This will suspend access for N students of its M ended runs"). Still open: should teachers
lose their run pages on a disabled version, as April said, or keep them to finish grading?
If teachers get blocked, the confirm should name them again.
