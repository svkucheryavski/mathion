---
worth: yes
where: site/authoring.html:48
added: 2026-12-04
---
# the website's Authoring and Teaching pages describe one admin per course

`site/authoring.html` and `site/teaching.html` say that a course has one author (the course admin), who
also creates and manages its runs. Co-admins change that: a course has one main admin, set by the
superuser, and up to 20 co-admins, added by the main admin. A co-admin writes and publishes the
course but does not archive, revert, disable, enable or delete a version, and gets no teacher's view of
any run unless made a teacher of it (a co-admin enrolled as a student keeps their own student pages).
Publishing by block, the next project, changes how the Authoring page describes publishing as well.

Both pages change in the release that ships co-admins together with publishing by block, not before:
the live site describes the released version (owner, 2026-12-02; design
`docs/superpowers/specs/2026-12-03-co-admins-design.md`, "Non-goals").

Places to change:

- Authoring: the intro (`authoring.html:48`) names one course author; add the main admin, the co-admins
  and the Course admins dialog, and say what only the main admin can do.
- Teaching: the intro (`teaching.html:45`), "What a run is" (`:49`, "course admins also see the runs of
  their courses"), "Creating a run" (`:53`, `:55`, and the screenshot's alt text and caption at `:54`)
  and the Teachers tab (`:59`) say "course admin" where only the main admin can act. The roster, groups
  and mini-projects (`:62`, `:73`, `:87`) say "teachers or course admins": a co-admin who does not teach
  the run can do none of it. "Who does what" (`:116-126`,
  its sentence and its table) is the page's main statement of the roles and needs the main admin, the
  co-admins and "roles add up".
- Screenshots: the versions page (`auth-versions.png`, `shots.json:132`, used at `authoring.html:80`),
  once the Course admins button is on it; optionally the panel's Courses page (`run-courses.png`,
  `shots.json:386`, `running.html:140`) with a co-admin, to show "+ 1 co-admin".
- The publishing section of Authoring, when publishing by block is built.
