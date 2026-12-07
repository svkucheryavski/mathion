# Co-admins and overwrite protection — design

Status: rev 2 (2026-12-03), approved by the owner on 2026-12-03 (rev 1, then rev 2's changes together with
the roles plan). The owner's decisions are marked
*(owner)*; the calls I made are marked *(my call)* and are open to correction. Rev 1 was reviewed in three
rounds before it was shown (two builder checks, a roles lane and an overwrite-protection lane; the last
round 0 Critical / 0 Important from both lanes, every finding folded in). Rev 2 adds what Codex's check of
the design and the plan's reviews found: "Roles add up" under R2, the import build's guard under P3 with its
test in P6, and the CSS units line in Constraints.

## Intent

Today a course has exactly one admin, who writes the course and manages its runs. Courses are usually written
by several people. The owner wants a course to have **one main admin** and any number of **co-admins**: the
co-admins write the course, the main admin stays in charge of it.

Once two people can edit one course, the editor's present rule (the last save wins, without a word) becomes a
way to lose work. So the second half of this design makes a save, a rename, a delete and a publish notice that
somebody else changed the thing first, and ask.

Both halves ship together: co-admins without the protection would lose each other's work.

## Goals

Roles:

- A course has one main admin, set by the superuser as today, and co-admins added and removed by the main
  admin, by email *(owner)*. The role is course-wide, not per version *(owner)*.
- A co-admin does all authoring: content, files, publishing, new versions and copies, imports, course
  download and upload, live preview *(owner)*.
- Only the main admin manages co-admins, deletes, archives or disables a version, and manages runs
  *(owner)*. Each of these is checked on the server and has a test in which a co-admin is refused *(owner)*.
- A co-admin sees no runs and no student data, unless the main admin makes them a teacher of a run; then
  they have a teacher's rights on that run only *(owner, 2026-12-03)*.

Overwrite protection:

- A save or a rename of something another person changed since the editor loaded it does not go through
  silently. It says who changed it and when, and offers **Reload** or **Keep mine** *(owner)*.
- Deleting an item, question or answer option that someone changed since it was loaded asks first
  *(owner, 2026-12-03)*.
- Publishing a version, and deleting one, ask first when someone else changed anything in it since the page
  was loaded *(my call: publishing freezes the structure, so nobody should freeze a half-written block
  without being told)*.
- Where the screen does not show the content itself (an item's row, a whole version), the confirm that a
  delete or a publish already shows says who changed the thing last and when, if that was someone else
  *(my call: the editor reloads quietly, so "since it was loaded" alone would protect for minutes only)*.
- The editor reloads itself when its browser tab is returned to, so people rarely work on an old copy and a
  warning means something *(my call)*.

## Non-goals

- Admins per block or per version (decided against, 2026-12-02).
- Showing who else is in the editor right now, or locking a page while someone edits it.
- Merging two people's texts. The choice is theirs or mine, per save.
- A history of overwritten text. **Keep mine** replaces the other person's fields for good; the question
  says so.
- Protecting a person from themselves. A person's own changes never raise a question (Rule 1 in P1), so
  their second tab, or a window opened from a tree that is behind their own last save, can overwrite their
  own work as today *(my call: it is the price of never asking a person about their own work)*.
- Protecting the order of things. A reorder replaces the order someone else set; the last one wins, as
  today.
- The teaching side. Two teachers on one run still follow "the last save wins", as today.
- Course files (the asset panel). A file with a name already in use is refused today and a used file asks
  before it is deleted; nothing changes there.
- Naming who deleted something. A save into a deleted item says the item is gone, as today.
- A co-admin leaving a course on their own. The main admin removes them.
- The project website's Authoring and Teaching pages. They change in the release that ships this together
  with publishing by block (owner, 2026-12-02); a backlog item records it.

## Anti-goals

- **A co-admin reaching student data** by any path: a run page, a run file, a dashboard, a list, a count.
- **A silent overwrite through a number that is too new.** Rule 2 in P1 prevents it; a design that
  "refreshes the number" without showing the content it belongs to would look fine and lose work.
- **A question when nobody else touched the thing.** A person working alone never sees one (Rule 1 in P1).
  Too many false questions teach people to press Keep mine without reading.
- **Anything worse for a course with one admin.** No question ever, nothing slower, the same emails. Three
  things are new for every course, with or without co-admins, so that no code has to ask which kind it is:
  the Course admins button, the quiet reload on coming back to the tab (P5), and the tree reload after a
  row action hits something deleted (P4).
- **Any change to the course archive.** The numbers below are bookkeeping of one server and are not written
  to the archive, so every downloadable course still uploads again (owner rule, 2026-11-28).

## Constraints

- Owner rules: no new dependencies (frontend or backend); Svelte 5; Postgres only; one-line code comments;
  everything in the same tab; edits open modal dialogs; authoring is used on laptops only.
- New app CSS uses px, as the app's other components do and its style check pins *(my call: the em/rem
  rule of 30 November was given for the website)*.
- One admin per course is enforced today by the unique key `uq_course_admins_course_id`
  (`backend/mathion/models.py:27`); the superuser panel changes that one row in place
  (`api/superuser_courses.py:185-199`).
- Authoring is guarded by one function, `require_course_admin` (`api/authz.py:13`). Runs are guarded by
  three more in the same file (`require_course_admin_for_run`, `require_run_admin_or_teacher`,
  `is_run_admin_or_teacher`), called from about forty places in nine files.
- Other files look the admin row up directly instead of calling those functions; the second table in R2
  lists every one.
- Every write to a version's blocks, sequences, items, questions, options and settings, in a draft or as a
  text correction in a published version, first takes the version's write lock and then reads its rows again
  (`api/draft_lock.py`). A compare-then-write placed after that lock cannot be raced by another save in the
  same version.
- The editor loads the whole version once (`GET /api/versions/{id}/admin-tree`,
  `frontend/src/stores/currentEditorVersion.svelte.ts`) and loads it again after most changes of its own,
  but not after most quiz edits: in the quiz only adding a question, deleting one and renaming the item
  reload it. It never loads it again on its own initiative.
- The tree holds a quiz only as a count of questions (`api/content.py:181`). The quiz window fetches its
  questions itself when it opens, and each question card fetches its own answers
  (`components/editor/quiz/QuizBody.svelte:80`, `ChoiceAnswers.svelte`).
- The item window saves with a Save button; the quiz editor inside it saves each question, answer and move
  at once, one request each, and two of them can be on their way at the same time (answers lock per
  question). Block and sequence names save at once. No screen edits a block's info; only the API does.
- Status 412 is used nowhere in the app today, so no existing error handler can mistake it for something
  else. The editor treats every 409 as "the version changed state: show the message and reload"
  (`lib/itemBody.ts`, `reportSaveFailure`).

## Approaches

### Roles

- **A. A role on the existing admin row (chosen, owner).** `course_admins` gets a role, `main` or `co`. Every
  check that means "may author" stays as it is and accepts both; a second, stricter check means "main admin".
- **B. A second table for co-admins.** Rejected: every authoring check would have to look in two places.
- **C. All admins equal, the main one named on the course row.** Rejected: the same person would be stored
  twice, and the panel's "one row, changed in place" logic would have to keep the two in step.

### Overwrite protection

- **A. One change number per page (chosen).** Each item (with everything in its quiz), block, sequence and
  the version's settings carries a number that goes up by one on every change, plus who changed it and when.
  The version as a whole carries one more. The editor sends the number it loaded; the server refuses when
  someone else changed the thing after that number.
  Cost: two people in the same quiz at the same moment are asked even on different questions.
- **B. A number on every question and answer option as well.** Warns only on the very same question. Rejected:
  a delete must then look at everything inside the thing, and three times as many places can get it wrong.
- **C. Locks ("Lars is editing this page").** Rejected: the owner chose a warning at save time; a lock needs
  a heartbeat, and a tab left open overnight keeps a page locked.
- **D. One number for the whole version only.** Rejected: two co-admins in different blocks would warn each
  other on every save.

## Part 1: roles

### R1. The data

`course_admins` gets `role`, `main` or `co`, required. Every existing row becomes `main`.

- At most one `main` row per course (a partial unique index), any number of `co` rows.
- A person appears at most once per course (unique on course and user).
- A course may have co-admins and no main admin, when the superuser removed the main admin. The co-admins
  keep authoring; nobody but a superuser manages its runs or co-admins until a main admin is set.
- At most 20 co-admins per course *(my call: a guard against a pasted list, far above a real team)*.
- The seed scripts under `backend/scripts/` add admin rows without a role; they must keep working (a
  default of `main` in the database does it).

### R2. Roles on the server

Two meanings, two checks:

- **May author**: superuser, main admin or co-admin. This is `require_course_admin`, unchanged.
- **Main admin**: superuser or main admin. A new check, used by everything in the "main admin only" list.
- **Run access**: superuser, main admin, or a teacher of that run. The three run functions in
  `api/authz.py` change from "any admin" to "main admin"; their callers do not change.
- **Roles add up** *(my call; found by Codex's check)*. Being a co-admin gives nothing of runs or students.
  A person who also holds another role keeps exactly what that role gives:
  - A co-admin who is a student in a run keeps a student's own view of that run (their mini-projects,
    group, submissions, evaluations and the run's files) and still reaches no staff route.
  - A co-admin who teaches run A gets every answer a teacher of run A gets. That includes today's refusal
    when the student they add is already active in another run of the course, which names that other run
    (`api/roster_ops.py:142-159`).

Main admin only *(owner list, plus my calls marked)*:

| What | Where |
|---|---|
| Add and remove co-admins | new endpoints, R3 |
| Delete, archive, disable a version | `api/versions.py` |
| Revert a version to draft, enable a version *(my call: they undo publish and disable)* | `api/versions.py` |
| Create a run, list a course's runs, publish, unpublish, delete a run | `api/runs.py` |
| Add and remove a run's teachers | `api/run_teachers.py` |
| Everything on a run that today accepts "course admin or teacher", when not a teacher of that run | the three run functions |
| Delete a mini-project that already has submissions | `api/mini_projects.py:286` |
| The course-level enrol endpoints, which no screen uses any more *(my call: they hold student data)* | `api/enrollment.py` |
| Change the course's name or description through `PATCH /api/courses/{id}` *(my call: no screen uses it; it is about the course, not its content)* | `api/courses.py:129` |

Everything else that `require_course_admin` guards stays open to co-admins: versions (create, copy, settings,
publish, list), blocks, sequences, items, questions, options, files, the admin tree, live preview, Open edX
import, archive download and upload. That includes discarding an unfinished import's own draft
(`api/olx_import.py:201`): without it a co-admin could not cancel an import. It is not "delete a version",
and it must not become one. Today it removes any draft without blocks whose label starts with one of the
two "unfinished import" prefixes, and a label can be set by hand (`api/versions.py:150`), so a co-admin
could empty a real draft, relabel it and discard it. Discard therefore gets a third condition: nothing was
ever changed in the draft, that is, its whole-version number (P2) is still 0. A draft that was built, edited
or emptied by hand has a higher number and is kept; removing it is "delete a version". A test shows a
co-admin cannot delete an emptied and relabelled draft this way. Labels and the archive stay as they are.

The direct lookups, each with its new meaning:

| Place | Today | Becomes |
|---|---|---|
| `api/teaching.py:45` (runs listed under Teaching) | any admin's courses | main admin's courses only |
| `api/run_assets.py:265` (reading a run's file) | admin or teacher | main admin or teacher |
| `setup_state.py:79-85` (the panel's "first course with an admin") | the admin row | the main row |
| `notifications/dispatcher.py:102` (is the admin email still due) | still the admin | still the **main** admin |
| `api/superuser_users.py:35,50,71` (Users page) | admin rows | see R5 |
| `api/superuser_courses.py` (Courses page) | the one row | see R5 |
| `api/auth.py:39` (`has_course_admin`) | any admin row | unchanged; one flag is added, R4 |
| `api/courses.py:21,54,87,108`, `api/versions.py:204`, `api/blocks.py:112`, `api/content.py:35`, `api/assets.py:161`, `api/preview.py:26`, `api/student.py:37,152` | any admin row | unchanged (authoring and reading the course) |

Tests *(owner rule)*: for every row of the "main admin only" table, a co-admin is refused and the main admin
is allowed. For run access, every route that serves run or student data is covered, wherever its address
starts: `/api/runs/`, `/api/mini-projects/`, `/api/submissions/`, `/api/evaluations/`, `/api/groups/`,
`/api/teaching/runs`, and the course-level runs and enrol routes. On each, a co-admin who is not a teacher is
refused, one who is a teacher is allowed, and a teacher of run A is refused on run B of the same course. A
route added later must not slip through, whether it calls one of the run functions or looks the admin up
itself; for example, a test that fails when a route under one of those addresses is missing from its list
of covered routes.

### R3. Managing co-admins

- `GET /api/courses/{id}/admins`: for anyone who may author the course. Returns the main admin (or none)
  and the co-admins, each with id, name, email and whether the account is disabled.
- `POST /api/courses/{id}/co-admins` with an email: main admin only. An unknown address gets an account, as
  adding a teacher does today (`api/run_teachers.py:27`). Refused with a plain sentence when the address is
  the course's main admin, is already a co-admin, or the course has 20. The row is written with the role
  `co` spelled out, never left to the database default.
- A disabled account can be added; it is listed as disabled and gets no email. An account the panel deletes
  at the same moment answers "This account was deleted", as the panel's assign does.
- `DELETE /api/courses/{id}/co-admins/{user_id}`: main admin only. It removes a `co` row only, so it can
  never remove a main admin. Removing someone already removed is done, not an error (as the panel's
  remove-admin, `api/superuser_courses.py:202`).
- Both writes take the course row lock first, then check that the caller is the main admin, then act. The
  panel's assign takes the same lock, so a superuser's change of the main admin cannot cross them: a main
  admin replaced a moment earlier is refused.
- A new co-admin gets an email, "You are now a co-admin of …", with the link to the course editor
  *(my call)*. It follows the admin email's rules, not the teacher email's: it is built from the course, it
  is skipped at send time when the person is no longer a co-admin of that course, the account is disabled
  or the course is gone (with the same second look under the course lock), and one still waiting is not
  queued a second time (add, remove, add sends one). Nothing is sent on removal.
- A removed co-admin loses access at once. A tab they still have open gets 403 on its next request, which
  the editor already handles (message, reload).

### R4. What the browser is told

- `is_admin` on a course keeps its meaning, "may author". A second flag, `is_main_admin` (true for a
  superuser too), is added wherever `is_admin` is sent: the course responses and `GET /api/my-courses`.
- The signed-in user gets one more flag: main admin of at least one course. The header shows **Teaching**
  for a teacher or a main admin; a co-admin who teaches nothing does not get it.

### R5. Screens

**The course's versions page** (`/courses/:slug/edit`) gets a **Course admins** button in its heading. It
opens a modal dialog:

```
Course admins                                      [×]
Main admin   Anna Berg · anna@uni.dk
Co-admins    Lars Holm · lars@uni.dk          [Remove]
             new@uni.dk · not signed in yet   [Remove]
[ email address              ]  [Add co-admin]
```

- The main admin and a superuser see it as drawn. A co-admin sees the same list without Remove and without
  the add row *(my call: authors should know who else writes the course)*.
- Remove asks first, in place, with the editor's existing confirm.
- There is one action per row, so no pencil and no edit dialog.
- A course without a main admin shows "No main admin" in the first line.
- When an add's email cannot go out because the site's email is not set up, a note under the field says "No
  email went out: email is not set up on this site. Ask the superuser to set it up." *(final review,
  2026-12-04)*.

**Main-admin-only buttons for a co-admin** are shown greyed, with the tip "Only the main admin can do
this" *(my call: a hidden button leaves a co-admin wondering where Delete went)*. They are Delete, Disable
and Enable on the versions page and Archive, Revert, Disable, Enable and Delete in the editor's bar.
Publish stays live. The server refuses them regardless. When it refuses one because the person has
become a co-admin meanwhile, the page loads the course again, so the buttons show the person's current
rights *(final review, 2026-12-04)*. A person removed from the course altogether gets today's "Course
admin access required" and no reload *(Fable, 2026-12-06; owner A)*.

**Course cards** (`/courses`): a co-admin's card has **Edit** but no **Runs** link, and its badge reads
CO-ADMIN instead of ADMIN *(my call)*. That holds for a co-admin who teaches a run of the course too: they
reach it through **Teaching**, as every teacher does.

**Run pages**: every read of `is_admin` under `pages/runs` and `components/runs` becomes "is the main
admin". That covers create a run, publish, unpublish, delete, the teachers tab's add and remove, the forced
delete of a used run file and of a mini-project with submissions, the roster tab, the disabled-version
banner, and the hints that tell an admin what to do next. A co-admin who teaches a run gets exactly
the teacher's view of it, with no button that the server would refuse. A co-admin who teaches no run of the
course and opens its runs page sees "You don't have access to this course's runs." The runs page must decide
that itself: the course lookup answers a co-admin, so today's code would show an empty list. On a run's
address, anyone the course answers but the run refuses sees "You don't have access to this run." *(owner
2026-12-04: the course's sentence is not true for someone who teaches another run of the course)*.

**Superuser panel**:

- Courses page: the Admin column shows the main admin as today and, when there are co-admins, "+ N
  co-admins" with their names in the panel's capped hover list. The panel does not edit co-admins *(my call:
  a signed-in superuser can open the course's versions page, where they count as the main admin)*.
- Changing the main admin keeps the co-admins *(owner)*. If the new main admin was a co-admin of that
  course, they become the main admin and are a co-admin no longer. The previous main admin is removed, as
  today; they do not become a co-admin *(my call)*.
- Removing the main admin keeps the co-admins. The Edit dialog says so on a course that has them: after
  "<course> will have no admin." it adds "Its co-admins keep their access." (for one co-admin, "Its
  co-admin keeps their access.") *(owner 2026-12-04, Task 11: the first sentence alone can read as "nobody
  can edit this course")*. A course without co-admins keeps the one sentence, and a co-admin whose account
  is disabled is not counted, as they cannot sign in.
- The panel's code reads "the course's admin row" in five places (`api/superuser_courses.py:79`, `:193`,
  `:206`, `:228`, and the assign's update in place) and each assumes one row per course. Each must read the
  main row only. Left as they are, once a course has a co-admin, the assign and the remove fail with a
  server error, the list may show a co-admin as the admin, and the delete count may leave out the wrong
  person's preview clicks. A promotion must not trip the new unique keys, and its failure must not be
  reported as "This account was deleted". Creating a course (`:162`) writes its admin row with the role
  `main` spelled out.
- Users page: the Admins filter and count include co-admins; the role chip of a co-admin says so. An
  account that is a co-admin "has data" and can only be disabled, exactly as a main admin's today.
- The count of students with progress shown before a course is deleted leaves out the co-admins' own
  preview clicks, as it leaves out the main admin's.

## Part 2: overwrite protection

### P1. The two rules everything else follows

> **Rule 1. A change is refused only when someone else changed the thing after the number the browser sent.**
> A person's own changes never count, from this tab or from another.
>
> **Rule 2. The number a browser sends is never newer than the content it showed the person.**
> Older is harmless: it costs a question. Newer loses work without a word.

Rule 1 is why a person working alone can never get a question, whatever order their requests leave or
arrive in, and whether or not a reply got lost. It also means a browser never has to move its number forward
after its own saves, so there is no chain of numbers to keep in step. (The first draft of this design had
such a chain; the review showed it asked people about their own changes.)

Rule 2 follows from one habit: **a number is taken only together with content, and kept for as long as that
content is on screen.**

- The tree brings each block, sequence and item with its number. The whole-version number is read before
  the blocks, so it can only be older than they are.
- An item window, the settings dialog and a name being edited each take their unit's number from the tree
  at the moment they are filled, and send that one number with everything until they are closed or loaded
  again. A tree that loads again underneath does not change it.
- A quiz window loads its questions and answers after it opens, so they can only be newer than its number.
- The trash inside an item window sends the window's number, not the tree's.
- An action with nothing typed (a delete from a row, Publish) sends the number of the tree as it is on
  screen. A row shows no content, so the confirm of such an action shows, from that same tree, who changed
  the thing last and when, if that was someone else (P4). That line is the content the number belongs to.

The cost of the habit: a window opened from a tree that is behind someone else's change asks at its first
save. That question is true, and P5 keeps the tree fresh.

One exception, on purpose: **Keep mine**, **Delete anyway** and **Publish anyway** send the number the
question was about, because the person has just been told what changed up to it.

### P2. Units and numbers

A unit is what one person edits in one go:

| Unit | Covers | Number on |
|---|---|---|
| Item | name, page text, video link, app file, and everything in its quiz: questions, answer options, their order | `items` |
| Block | name, info | `blocks` |
| Sequence | name | `sequences` |
| Version settings | label, info, quiz attempts | `course_versions` |
| Whole version | every change inside the version: all of the above, and adding, deleting and reordering blocks, sequences and items | `course_versions` |

- A number starts at 0 and goes up by one per change. With it the server keeps who made the last change
  and when, and the same three facts for the latest change made by a different person than the last one
  (its number is the number that change produced, not the unit's current one). When the person changing a
  unit is not its last writer, the old "last" facts become the "other" facts before the new ones are
  written; when they are the last writer, only the "last" facts move.
  That is enough to answer, for any caller: did someone else change this after number N, and who, and when.
  A person whose account was deleted later counts as "someone else": the "who" empties when the account
  goes, and the comparison must read an empty "who" as a different person.
- The tree carries, for each item and for the whole version, who made the last change and when. The
  versions list carries it for each version.
- A change to a unit raises the unit's number and the whole-version number, in the same transaction, after
  the version's write lock.
- Publishing, archiving, reverting, disabling and enabling raise nothing: they change the state, not the
  content. File uploads and deletes, rendering a preview of a text and checking an import raise nothing.
- Creating a unit records its creator as the last writer, at number 0, so a thing nobody has changed since
  still has a "who". A new version and a copy of a version start from 0. An import's build raises the new
  version's numbers, with the importer as the person, so a built draft is never at 0 (R2's discard rule
  relies on it). The numbers are not written to the archive.
- `content_updated_at` and the `updated_at` columns are left exactly as they are. They also move on
  reorders and do not say who, so they cannot serve.
- The tree endpoint reads the version row, with the whole-version number, before it reads the blocks. It
  does so today (`api/content.py:115`, then `:124`); that order is now required.

### P3. What is checked

The browser sends its number (the **base**) with the request. After taking the write lock the server asks
Rule 1's question about the unit. If someone else changed it after the base, the server changes nothing and
answers "changed elsewhere", with who, when and the unit's current number.

| Action | Unit asked about |
|---|---|
| Save an item (name, text, link, app file) | the item |
| Edit or delete a question or an answer option | the item |
| Add an answer marked correct to a single-choice question | the item |
| Rename a block or sequence, change a block's info | that block or sequence |
| Save the version settings | the settings |
| Delete an item | the item |
| Delete a block or sequence (they are empty by then) | itself |
| Publish a version, delete a version | the whole version |

Not checked: adding and reordering, anywhere (blocks, sequences, items, questions, answer options);
copying, downloading and importing a version (except the build's own guard, below); discarding an
unfinished import's own draft; archive, revert, disable, enable; files. Adding destroys nothing that someone wrote, with one exception, which is in the
table: an answer added as the correct one to a single-choice question makes the server unmark the others
(`api/questions.py:249`), and the editor marks a question's first answer correct on its own
(`components/editor/quiz/ChoiceAnswers.svelte:277`), so two people adding the first answer at once would
undo each other's answer key. A reorder is last-wins (non-goal). Unchecked changes still raise the numbers
P2 names: an added question raises its item's number, so a person about to delete that item is asked.

An import's build has one guard of its own *(my call; found by Codex's check)*. The draft exists, and is
open to every author, while the import's files upload (`components/editor/ArchiveImportModal.svelte:162`),
and the build then replaces its label, Info and quiz-attempt setting without looking
(`archive/importing.py:467`, `olx/apply.py:100`). So the build, of an archive and of an Open edX course
alike, asks Rule 1's question with base 0: if someone else changed the draft after it was created, the
build is refused, nothing is changed, and the answer names that person. The importer's own change never
refuses it (Rule 1), and uploading files raises nothing, so an importer working alone always builds. A
build is one transaction, so a failed or blocked build leaves the number where it was and the retry builds.

After a refused build the draft holds someone's change, so R2's discard rule keeps it. The import window
then says that the draft was changed by that person and kept, and that the import has to be started again;
it must not report the draft as built, which is how today's client reads a kept draft (`lib/olx/run.ts:208`).

**A request without a base is not compared.** That keeps every existing test and script valid, and it is
what a tab opened before the upgrade sends until it is reloaded. The editor itself sends a base with every
checked action, through one helper; a test lists the checked actions and fails when one goes out without.

The versions page lists versions without opening them. Its list carries each version's whole-version
number, and Delete there sends it.

### P4. The answer and the questions

"Changed elsewhere" is its own status and code, one no existing handler reads as something else (status
412 is free today; the builder may choose another as long as that holds). The editor's general "409: show
the message and reload" handler must never swallow it.

The question appears in place, where the action was started, with the editor's existing in-place question:

- Save, rename, a quiz edit:
  **"Lars Holm changed this item 5 minutes ago."** — Reload · Keep mine · Cancel
- Delete an item, question, option, block or sequence:
  **"Lars Holm changed this item 5 minutes ago. Delete anyway?"** — Delete anyway · Cancel
- Publish, delete a version:
  **"Lars Holm changed this version 2 minutes ago. Publish anyway?"** — Publish anyway · Cancel

A window's Save asks in the window's footer, in place of Discard and Save, near the button that was pressed:
the item window as the version settings window already did *(owner, 2026-12-07, from the Safari pass)*. In
the item window, the trash's question, an app upload and a quiz window's title ask at the top of the window,
under its header; any other quiz edit asks at the edit itself.

What the answers do:

- **Reload** loads the tree again and then builds the open window anew from it. A quiz body is mounted
  anew, so its questions and every card's answers are fetched again; the editor's existing lighter refresh,
  which keeps cards as they are, is not enough here. What was typed in the window and not saved is lost; the
  button's tip says so.
- **Keep mine** sends the same change again with the number the question named. Only the fields that person
  changed replace the other person's. If somebody changed the thing once more in the meantime, a new
  question appears. After it goes through, the window is loaded again exactly as Reload does, so it shows
  the other person's remaining changes and holds a current number. If that reload fails, the window keeps
  its old number and simply asks again at its next save; nothing is lost.
- Two quiz changes can be refused at the same moment (two answers marked in quick succession). Each keeps
  its own question. The window is loaded again after Keep mine or Delete anyway only when no other question
  is open in it, none of its requests is on its way and nothing in it is unsaved, so neither a second
  change nor a text kept by Cancel is dropped. Reload does not wait: it gives up what is not saved, as it
  says.
- **Delete anyway** and **Publish anyway** work the same way: the number the question named, a new question
  if something changed again.
- **Cancel** closes the question and leaves everything as typed, so a long text can be copied out first.
  After Cancel on a delete or a publish, the tree (on the versions page, the list) loads again, so the
  person can look at what changed.

The name is the full name, or the email when there is none, or "someone" when the account is gone. The
question names the latest other person only; Keep mine also replaces what earlier people changed in the
same fields.

**The confirms that exist today.** Deleting an item from its row, Publish and Delete version (in the
editor's bar and on the versions page) already ask "Delete …?" or "Publish …?". When the last person to
change the item or the version (or to create it) is not the person asking, that confirm gains one sentence
from the tree or list on screen: **"Lars Holm changed it 1 hour ago."** It adds no click. It is not shown
when the person asking changed the thing last, so it does not sit on every confirm of a co-written course
and lose its meaning; the price is that a person who renamed an item after someone else rewrote it is not
told. The request still carries the number, so a change that lands between the load and the click raises
the question above. The trash inside an item window and the deletes inside a quiz need no such sentence:
the window shows the content.

An app file is saved in two steps, an upload and then the link to it, and a failed link removes the upload
(`components/editor/item/AppBody.svelte:151`). A link refused as "changed elsewhere" removes it too, so no
file is left behind if the window is closed on the question. Keep mine repeats both steps.

A save from an open window into something deleted meanwhile keeps today's behaviour: the message, and the
window stays open, so a long text can still be copied out. The tree loads again when that window is closed,
not before: a tree without the open item closes its window at once
(`pages/editor/VersionEditPage.svelte:111`). A row action that hits something deleted reloads the tree
straight away *(my call; today a 404 reloads nothing)*.

### P5. Coming back to the tab

When the editor's tab becomes visible again, the version's tree loads again, if and only if nothing would
be disturbed: no item window or dialog open, no in-place question open, no name being edited, nothing
unsaved, no request running. At most once in ten seconds. A reload that fails here stays silent, without
the page's "couldn't refresh" banner: a laptop waking from sleep often has no network yet, and the page
keeps what it had. The app already reloads on `visibilitychange` in one student place
(`pages/MiniProjectDetailPage.svelte:162`).

The page has no single "a request is running" flag today; the busy states sit in the page, the accordions,
the quiz and the app body. The builder gives P5 one way to ask.

A window opens from the tree as today. No extra request is made when a window opens *(my call: a second
round trip on every open would slow every author down to spare a rare question)*.

### P6. Tests

- Server, per row of the P3 table: nothing changed after the base (goes through, numbers up by one, who and
  when set); someone else changed it after the base (refused, nothing changed, the answer names them); only
  the caller changed it after the base (goes through); no base (goes through).
- Server: the bookkeeping with three people, in the orders that tell "the last writer" from "the last other
  writer" apart (A B A; A B C; A B A B), each asked with several bases.
- Server: one person's two requests with the same base, at the same time: both go through. Two people's
  requests with the same base: exactly one goes through.
- Server: every authoring write route raises the whole-version number, and a write endpoint added later
  cannot forget it; for example, a test that fails when a write route under a version is neither covered
  nor on its short list of routes that raise nothing by design.
- Browser code: a window's number is the tree's at the moment it is filled and does not move when the tree
  loads again; the window's trash sends the window's number; Keep mine sends the number from the question
  and then loads the window again; Reload mounts a quiz's cards anew.
- Server: two people each add the first answer to the same single-choice question; the second is refused.
- Server: someone else saves the settings of an unfinished import's draft while its files upload; the build
  (archive and Open edX) is refused, the answer names that person and those settings stay. The importer's
  own uploads and own settings change do not refuse it. A build that failed or was blocked leaves the
  number at 0, and the importer's retry builds.
- Browser code: after a refused build the import window says the draft was changed by that person and
  kept; it does not say the draft was built.
- Browser code: the delete and publish confirms show the sentence when the last writer in the tree is
  someone else and not otherwise (an item just created by someone else included); a save that hits a
  deleted item leaves its window open with the text in it.
- Browser code: a person alone who edits a quiz at length (two answers saved at once, a move during a
  save), closes the window, opens it again, edits, closes, deletes the item or publishes, never gets a
  question.
- A browser pass with two signed-in people (a main admin and a co-admin), run in agent-browser; only what
  is specific to Safari goes to the owner.

## Files this touches

- Backend: `models.py`, two Alembic revisions (roles; numbers), `api/authz.py`, the files in the two R2
  tables, a new `api/course_admins.py`, `notifications/templates.py` and `dispatcher.py`, `schemas.py`, the
  authoring write endpoints (`api/blocks.py`, `items.py`, `questions.py`, `versions.py`, `olx_import.py`,
  the archive import), `api/content.py` (the tree carries the numbers), `api/version_clone.py`.
- Frontend: `lib/types.ts`, `lib/versionPermissions.ts`, `lib/api.ts` (a way to send a base), a new helper
  for checked writes, `stores/currentEditorVersion.svelte.ts`,
  `pages/editor/VersionsPage.svelte` and `VersionEditPage.svelte`, the editor components that write
  (`BlockAccordion`, `SequenceAccordion`, `ItemEditorModal`, `VersionSettingsModal`, the item bodies, the
  quiz editor), a new course admins dialog, `components/course/CourseCard.svelte`,
  `components/chrome/AppHeader.svelte`, the run pages and tabs that read `is_admin`, the panel's Courses
  and Users pages.
- Docs: a backlog item for the website pages. Nothing else in the repository states one admin per course.

Work on the editor that the sections above imply and a plan should count:

- The in-place question has two answers today, confirm and cancel (`lib/askInPlace.svelte.ts`,
  `components/ui/AskSlot.svelte`). Reload · Keep mine · Cancel needs a third.
- About ten places in the quiz editor write on their own and each needs the question and the repeat: marking
  an answer, an answer's text, deleting an answer (`quiz/ChoiceAnswers.svelte`), the key answer
  (`quiz/KeyAnswer.svelte`), the question text and the explanation (`quiz/QuestionTextModal.svelte`,
  `quiz/ExplanationModal.svelte`, which are windows on top of the item window), deleting a question
  (`quiz/QuizBody.svelte`), and the quiz's name.
- Building the item window anew needs more than its present key, the item's id
  (`pages/editor/VersionEditPage.svelte:738`).
- The trash inside the item window belongs to the page and reads the item from the live tree
  (`pages/editor/VersionEditPage.svelte:269`); the window must hand it its own number.

## Left to the builder

- How the base travels (a request header fits every case, including deletes), its name, and the status and
  code of "changed elsewhere". Settled: the header `X-Mathion-Base` on every method, DELETE included;
  status 412 with `error_code: "changed_elsewhere"` *(plan, 2026-12-04)*.
- How the server stores the six facts per unit (P2), and their names. Settled: six columns on each unit
  (`change_no`, `changed_by_id`, `changed_at` and the `other_` three); a version has a second six, `tree_…`,
  for the whole version *(plan, 2026-12-04)*.
- The names of the new columns, flags, checks and endpoints, where this text does not fix them.
- Whether a save that changes nothing raises the number (raising it always is simplest and errs on the safe
  side). Settled: it raises it; a settings save with no field returns early and raises nothing *(plan,
  2026-12-04)*.
- The order of the work. A natural one: roles on the server, roles on the screens, numbers on the server,
  questions in the editor, the reload on coming back to the tab. Each half can be built and reviewed on its
  own; they are merged together.
- The exact layout of the course admins dialog and of the panel's "+ N co-admins", within the panel's and
  the editor's existing styles.
- Two notes on the import build's guard (P3), from the last review of rev 2, for the overwrite-protection
  plan to settle:
  - The window's "changed and kept" sentence should cover every case where discard keeps a draft that was
    not built, not only a draft someone else changed. One rare case is left: the importer changes their
    own draft's settings while the files upload, and the build is then blocked.
  - The guard's base 0 is fixed on the server. The rule "a request without a base is not compared" does
    not exempt the build, also for a tab opened before the upgrade.

  Settled: discard's "kept" answer says `built` or `changed` and, for `changed`, who and when. The window
  says "Lars Holm changed this draft 5 minutes ago, so the import stopped and the draft was kept. Start the
  import again." for a refused build, and "… so it was kept." (or "You changed this draft, so it was
  kept.") for a refused Delete; a built draft keeps today's sentence. The build's base 0 is fixed on the
  server *(plan, 2026-12-04)*.

### Other calls of the overwrite-protection plan

- The question's unit words: "this item", "this block", "this sequence", "the version settings", "this
  version" *(plan, 2026-12-04)*.
- The buttons are Reload, Keep mine, Cancel, in that order, with Cancel focused. Keep mine is red, because
  it replaces someone's work. Reload has the tip "Shows their version. What you typed here and did not save
  is lost." *(plan, 2026-12-04)*.
- A delete or publish confirm names the last other writer at its end, when there is one: "Delete "Intro"?
  This cannot be undone. Lars Holm changed it 1 hour ago." *(plan, 2026-12-04)*.
- "A request is running" (P5) is one count of requests on their way. "Nothing open" is read from the page:
  no dialog, no in-place question, no title being renamed and no open field *(plan, 2026-12-04)*.
- The versions list carries the number for the course's admins and for superusers; a teacher's list does
  not carry it *(plan, 2026-12-04)*.
