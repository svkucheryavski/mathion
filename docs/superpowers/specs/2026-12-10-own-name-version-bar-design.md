# Own name + version bar — short design

Owner request, 2026-12-10. Two small, independent changes; approaches and the open calls chosen by the owner.

## 1. Version bar: state buttons only in the version list

**Why.** Disable, Enable and Delete already sit in the version list as icons; inside a version they are
duplicates, and Delete in the editor is easy to hit by mistake.

**What.**
- In `VersionEditPage.svelte`, the bar under the blocks (`.state-actions`) drops the Disable, Enable and
  Delete buttons and the code behind them that nothing else uses. Archive stays: it is the only place to
  archive a published version. The version list (`VersionsPage.svelte`) does not change; its Delete keeps
  its own confirm and "Delete anyway?" check.
- The bar renders only when `perms.canArchive || barAsk.open`, so it takes no space when it has nothing to
  show but stays while an Archive question is open. It keeps `bind:this={barEl}` and its `inert` attach.
  After a successful Archive, focus falls back to the course link as now (`barFirst`).
- `canDisable`, `canEnable` and `canDeleteVersion` leave `lib/versionPermissions.ts` with their tests; they
  have no other user. The editor's import of `deleteVersion` (from `lib/checkedWrites`) goes with its
  Delete button; the list keeps using it.
- The disabled-version banner ("… Enable it first.") becomes "This version is disabled — editing is not
  allowed. Enable it in the version list.", with "version list" a link to the course's version list.

## 2. Users change their own name

**Why.** Many accounts are created with an email only, so the header and the teacher views show an email
where a name belongs, and people cannot fix their own name.

**Who.** Everyone signed in to the app (students, teachers, admins, and the superuser when it uses the
app), any time (owner). A disabled account has no valid session, so it cannot rename itself.

**Dialog (approach A, owner).** The name (or the email, when there is no name) in the app header
(`AppHeader.svelte`) becomes a button. It opens a small modal dialog "Your name" with one Name field,
filled with the current name, and Cancel / Save. A name is required (owner): people can change their name
but not remove it, so Save refuses an empty field with a message. Same rules as the superuser's account
dialog otherwise: trimmed, at most 200 characters, no line breaks or tabs. After Save the header shows the
new name at once (the session's user is replaced with the server's answer). The button keeps the 400px
rule: a long name still gets an ellipsis, and the dialog works at 400px (students use phones). Server
errors show in the dialog. The superuser panel's own header (`SuperuserShell.svelte`) stays as it is: the
superuser edits names in its Users page and can still clear one there.

**Server.** `PATCH /api/auth/me` exists (sets `full_name`) but nothing uses it. Its body becomes exactly
`{"full_name": "<name>"}`: `full_name` is required, trimmed, 1–200 characters, no control characters (the
rule of `_panel_person_name`, except that empty is refused, not "no name"); unknown fields are refused
(422). It answers with the same user shape as `GET /api/auth/me` (with the role flags), so the header keeps
Authoring and Teaching. It keeps the CSRF header check every signed-in write has.

**After a rename.** The header updates at once; other places on an open page (the person's own row in a list,
"(you)" lines, other tabs) show the new name at their next load. A roster import fills a name only when the
person has none. Today it checks a value it read earlier (`api/run_roster.py:235-236`), so a name saved in
between could be overwritten; the fill becomes one conditional update in the database (`UPDATE users SET
full_name = … WHERE id = … AND full_name IS NULL`), so a name someone chose is never overwritten. It stays where
the assignment is now: after the conflict check (a rejected row changes nothing) and inside the row's savepoint
(a failed row rolls it back). It runs with `synchronize_session=False` (or as a Core update), the ORM assignment
goes, and `target.full_name` is expired afterwards, so memory never shows a name the database did not store.
Tests read the name back with a fresh query: a nameless account gets the import's name; an account with a name
keeps it; a name saved between the read and the fill survives (via the existing `batch_between_users` interleave
hook, as in `tests/test_concurrency_batch.py`; the old in-memory check must fail it). My call: the import's name
is cleaned before the fill and never refuses a row: every run of control characters (the set `_CONTROL_CHARS`,
which includes tabs and line breaks) becomes one space, then the name is trimmed, and empty means no name.
A name with no letter or digit (for example only invisible characters) also means no name, in the import,
the own-name dialog and the superuser panel. So the import cannot store a blank-looking name or one the
own-name dialog would refuse. `max_length=200` on `RunStudentBatchRow.name` stays as it is. The superuser's
own edit stays a deliberate overwrite (last save wins).

**Names are free.** A user may choose any name, also one someone else has. Teachers tell people apart by
the email (below) and the superuser can change a name back. Ruling — cost if wrong: a student could pose as
someone else to group-mates, who see names only.

**Email in teacher views (owner).** Wherever a teacher view names a person by name alone, the email is shown
too, so two people with the same name can be told apart:
- the progress grid's student rows (`RunProgressTab.svelte`): rows keep today's height, no email line is added
  (owner: a second line would make every row twice as tall). The email is a hover tooltip: a native `title` on
  the `.pg-name` span (not on the `<th>`). The email is also visually hidden text (the file's `.sr-only`, with
  a leading space) inside `.name-box` as a sibling of `.pg-name`, so the row header reads name, email,
  "disabled"; and the grid cells' labels (`cellAriaLabel`) name the student with the email. A student without
  a name already shows the email, so gets no tooltip and no hidden text, and the cell label names it once.
  Keyboard and touch users see the email in the item dialog, which every cell opens. Ruling: the grid's own
  tip (`.pg-tip`) is not used, because `placeTip` cannot place a tip over the pinned name column; the cost is
  two tooltip looks in one table. Tests: `RunProgressTab.svelte.test.ts` gets a test for a named student
  (the `title`, the hidden email, the cell label); its existing row-shape test (a student without a name)
  stays as it is; its dialog-name test (`:429`, named exactly "Alice") and the `DashboardSidePanel` test
  fixtures (`submitted_by`/`evaluated_by` without `email`) follow the new shapes;
- the item dialog's title area (`DashboardSidePanel.svelte`); the dialog's accessible name includes the
  email too (the email line inside the title, or a second id in `labelledby`);
- the submission cards' "submitted by" and "evaluated by" (`SubmissionCards.svelte`). The dashboard's user
  reference (`_serialize_user_ref` in `api/dashboard.py`, fed by four queries) also sends `email`. A person
  without a name shows the email once, in place of today's account number.

In the item dialog and on the submission cards, when a person has a name, the email is a second, smaller muted
line; when they have none, the email is shown once. These views are only for a run's teachers and the
course's main admin, who already see every student's email in the roster; nothing new is shown to anyone
else.

## Approaches considered

- Dialog: A, the header name opens a modal (chosen); B, a menu with "Change name" and "Log out" (an extra
  step); C, a "My account" page (against the owner's rule: edits in modal dialogs, same tab).
- Email in teacher views: A, a second muted line (chosen for the item dialog and the cards); B, only a hover
  tip (chosen by the owner for the progress grid, so rows keep their height; touch and keyboard users find the
  email in the item dialog); C, "Name (email)" on one line (makes progress rows much wider).
- Empty name: refused in the own-name dialog (chosen; avoids a teacher showing as "invited" again or
  dropping from students' teacher list); allowing it would need a real "has signed in" check on the
  Teachers tab.
- Version bar: one sensible way (remove Disable, Enable, Delete; keep Archive).

## Non-goals

- Changing one's own email (the superuser does that; email is the sign-in).
- Student pages get no email lines (they show no more of anyone's email than today).
- The course editor's "X changed it" lines stay name only (owner): co-admins are few, and the Course admins
  dialog shows each email.
- The Progress CSV does not change. The Submissions CSV gains `latest_submission_by_email` and
  `latest_evaluation_by_email`, each right after its name column (owner, 2026-12-11); the columns after the first
  move one place right and those after the second two places, as `docs/release-notes/own-name-and-emails.md` says.

## With the release

The website's editor picture (`site/img/gallery-editor.png`) shows Disable in the bar, and its alt texts
(`site/authoring.html`, `site/index.html`) say "Archive and Disable": retake the picture and fix both alts.
The progress pictures (`site/img/gallery-progress.png` on Home and Teaching, `site/img/feat-progress.png` on
Home) do not change (the grid's email is a tooltip), so they need no retake. My call: the Taking a course page gets one
plain sentence that you click your name at the top to change it.

## Left to the builder

The dialog's exact layout and labels, how the email line is styled in each view (within the design
tokens), the visual-gate pins for the changed bar, header and views, and the tests.
