---
worth: yes
where: site/authoring.html:48
added: 2026-12-04
---
# the website's Authoring and Teaching pages describe one admin per course

`site/authoring.html` and `site/teaching.html` say that a course has one author (the course admin), who
also creates and manages its runs. Co-admins change that: a course has one main admin, set by the
superuser, and up to 20 co-admins, added by the main admin. A co-admin writes and publishes the
course but does not unpublish a block, archive, disable, enable or delete a version, and gets no teacher's view of
any run unless made a teacher of it (a co-admin enrolled as a student keeps their own student pages).
Publishing by block changes the Teaching page and some screenshots as well (see its item below).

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
- Screenshots: the versions page (`auth-versions.png`, `shots.json:132`, used at `authoring.html:82`),
  once the Course admins button is on it; optionally the panel's Courses page (`run-courses.png`,
  `shots.json:386`, `running.html:140`) with a co-admin, to show "+ 1 co-admin".
- Publishing by block (its Authoring section is done on `feat/block-publishing`):
  - Teaching, "Creating a run" (`teaching.html:53`): a run no longer uses the newest published version;
    the main admin picks its version from the published versions that are not disabled (the newest is
    preselected).
  - Teaching, Publish readiness (`teaching.html:55`): add the check "At least one block published"; the
    overview screenshot's alt text (`:56`, "four checks met") changes with it.
  - Learning, the course page (`learning.html:51`): it lists the course's published blocks, not all of them.
  - Until the release the Authoring page (already updated) and the Teaching page disagree on which version
    a run uses: publish the site (`site/tools/publish.sh`) only together with the release.
  - Screenshots: the editor (`gallery-editor.png`, alt text at `authoring.html:89` and `index.html:47`)
    shows Revert, now gone: retake it with a block's state pill and Publish/Unpublish on its header row.
    Version settings
    (`auth-settings.png`, alt text at `authoring.html:83`): its note now reads "Only a draft can change its
    info"; retake it and update the alt text. The versions page (`auth-versions.png`) shows the new state
    labels, e.g. "1 of 3 blocks published".
