# Changelog

What changed in each Mathion release, newest first. A version is the server image tag (`ghcr.io/svkucheryavski/mathion:vX.Y.Z`);
the `mathion` CLI released alongside it is named next to the date. Changes not yet released are under Unreleased. Versions before v0.3.0 have no notes.
When an image is released, its section here becomes the text of its GitHub Release. `sh scripts/release.sh vX.Y.Z`
prepares a release: it turns Unreleased into that version's section, pins the CLI to the image and tags both.

## Unreleased

## v0.13.0 — 2026-12-27 · CLI cli-v0.11.14

### Quizzes

- After each attempt every question shows Correct, Partly correct or Incorrect, also on past courses; attempts made before this release have no marks.
- Try again keeps the answers of the last attempt; at least one answer must change before Submit, unless a corrected answer key would now grade them differently.
- Finish quiz ends a quiz early after a confirm: the score stays and the correct answers are shown.

## v0.12.6 — 2026-12-25 · CLI cli-v0.11.13

### Open edX import

- A formula question whose sample variables list a plain number (Studio accepts `2,n,I,1`) now imports: the
  numbers are dropped with their ranges, and the report says so. Before, the question was skipped.
- A numeric answer other than 0 with tolerance 0 is now reported as an exact answer checked to 10 decimal places,
  instead of "tolerance widened to ± 0.00000000005".

## v0.12.5 — 2026-12-25 · CLI cli-v0.11.12

### Quizzes

- A maths formula answer with `=`, `<` or `>` now says that a formula cannot use the sign and to write only the
  expression, instead of "check its signs and brackets".
- A chemical formula answer field now shows how to type a formula: an example equation and a short line on counts,
  charges, states, the hydrate dot and the arrows. Students also read that spaces do not matter and capital letters
  do.

## v0.12.4 — 2026-12-24 · CLI cli-v0.11.11

### High contrast

- In Windows High Contrast, the current page in the header and in the superuser panel now has a ring, not only
  bolder text.
- In Windows High Contrast, a single choice question now shows the dot in the chosen option.
- In Windows High Contrast, the superuser panel's page links now look greyed out while a save runs.

## v0.12.3 — 2026-12-23 · CLI cli-v0.11.10

### Quizzes

- In a drag and drop question, pressing the right mouse button while dragging an item now cancels the drag:
  the item goes back to the list instead of dropping where the pointer is.

## v0.12.2 — 2026-12-23 · CLI cli-v0.11.9

### Screen readers

- VoiceOver now reads the courses or runs behind a role chip on the superuser Users page, and the
  co-admins behind the chip on the Courses page.
- "Title is required" is read out when a block or sequence is renamed to an empty title.
- The quiz score and the attempt count after Submit are read with a pause between them.
- The mini-project file field is read as "Drop a PDF or click to pick", then by the picked file's name.
- A student's row in the run Progress grid is read with the email and "disabled", not only the name.

## v0.12.1 — 2026-12-23 · CLI cli-v0.11.8

### Quizzes

- Single and multiple choice options now run the full width of the question, as its text does.
- In a drag and drop question, the zone an item would land in is highlighted while the student drags it,
  or moves the mouse over the board with an item picked up, also when zone borders are hidden.

## v0.12.0 — 2026-12-22 · CLI cli-v0.11.7

### Formula answers

- A Text question can now take a maths formula or a chemical formula as its answer, chosen under "Kind of
  answer" when the question is added or in its answer dialog while the block is unpublished.
- Students type formulas the Open edX way (`x^2/(1+sqrt(x))`, `SO4^2-`), never LaTeX, and see the formula
  drawn under the field as they type. A maths formula that cannot be read is pointed out and the quiz
  cannot be submitted until it is fixed, so no attempt is used on it. A chemical formula that looks wrong
  gets a hint but can still be submitted, and is graded as usual.
- A maths answer counts as right when it gives the same value as the correct formula at random points, so
  `a*a*a` is right for `a^3`. The author sets each variable's range, the number of points, the tolerance
  and whether capital letters count. A chemical answer must match exactly: capital letters count, spaces
  do not.
- Open edX formula questions now import as maths formula questions instead of being skipped. Course
  download and upload carry the kind and the settings (archive format 4; older archives import every Text
  answer as plain text).

## v0.11.0 — 2026-12-22 · CLI cli-v0.11.6

### Runs of a disabled version are read-only

- When a course version is disabled, its students lose access as before. Its teachers and admins keep
  every run page, so they can still look back: progress, submissions, grades, files, and the
  mini-project assignments (the pencil now reads "View").
- Nothing that reaches students or changes their records goes through: no grading or grade changes, no
  roster or group changes, no run settings, no mini-project or run file changes, and no deletion of the
  run. Emails to its students stop while the version is disabled. The buttons are greyed out with the
  reason, and the run page shows a banner.
- Unpublishing a run and adding or removing its teachers still work.
- To finish grading, keep the version enabled until grading is done, or have the main admin enable it
  again in the course editor. The disable question now says what teachers keep.

### A taller header logo

An uploaded logo now shows up to 33 px tall in the header and on the sign-in page (it was 20 px and 28 px),
with 5 px above and below it in the bar. Empty space inside the PNG counts, so crop it tightly; a logo at
least 66 px tall stays sharp. On narrow phones the name gives way first, and Logout always stays in the bar.
Nothing changes for the default Mathion logo.

## v0.10.0 — 2026-12-20 · CLI cli-v0.11.5

### Past courses, and a fresh start in every run

Students can now read the courses they took before. Below "Your courses" there
is a list "Past courses": their earlier runs, and courses they were taken off.
A past course opens as the pages they know, read-only: the lessons, their
progress, their last quiz answers and, for a run, the mini-projects with their
group's reports and the feedback. A line at the top says what it is and links
to the current course.

A student can join a new run of a course once the old one has ended. Before, a
student could be in only one published run of a course. Two runs of a course at
the same time are still not possible: Mathion checks this when a student is
added or imported, when a run is published and when its dates change.

Every run now has its own progress. A student who joins a new run starts with
nothing covered and all quiz attempts, also when it uses the same version of the
course. Last year's results stay in last year's run, for the student and for
its teachers. While a student takes the course again, the old quizzes show only
the score; after the new run has ended they show the answers again.

What else changes for teachers:

- Reports can be handed in only for the student's current run. Somebody who has
  moved to a new run cannot hand in for the old group any more.
- Deleting a run also deletes the progress made in it. The dialog says so.
- If a student is moved to another run while a course page is open, the page
  loads the new run and says so when it notices. Quiz answers meant for the old
  run are refused, so they never use up an attempt in the new one.
- If someone else signs in from a second tab, a report handed in from the first
  tab is no longer recorded under their name; the first tab reloads.

The update adds one database change; `mathion update` applies it. Nothing is
deleted: each run gets its own copy of the progress its students have now. Two
things follow:

- A student who is already in a coming run of the same version keeps the
  earlier progress there too. Students added after the update start fresh.
- Progress of a student who is on no run of a version stays with the version.
  If they are added to their old run again, they start fresh.

Going back to an older Mathion needs the backup that `mathion update` makes
first.

### Profile photos, and a name at the first sign-in

People can now add a photo of themselves. It shows beside their name: at the
top of the page, on a run's Roster, Progress, Submissions and Teachers tabs, on
the student's course page (the teachers) and on the mini-project page (the
group, who submitted and who evaluated). Without a photo there is a drawn
silhouette.

A photo is seen only by people who see that name in the app: a student's photo
by the run's teachers, the course's main admin and the student's own group; a
teacher's photo by the students and the other teachers of the run, and by the
course's main admin. A photo also stays beside a submission or evaluation for
everyone who can open that work, after the person has changed group or left the
run. The superuser sees every photo on the Users page and can remove one there,
in Edit.

Click your name at the top of the page to change your name or photo. The photo
is cut to its middle square and made small in the browser before it is sent,
and location and other camera data are removed.

Someone who signs in without a name is now asked for it before a page opens.
The photo can be added there too, and is optional. The superuser panel and Live
preview do not ask.

Smaller changes:

- Text fields have a slightly darker border, so they are easier to see. In a
  dialog, a field with an error has a red border. The border is a new colour in
  the theme file, `--border-field`; a theme uploaded before keeps working.
- Log out shows only a loading sign until it is done.
- If another account signs in from a second tab, a name or photo saved in the
  first tab never goes to the wrong account.

The update adds one database table for the photos. `mathion update` makes it;
photos are part of the database, so backups include them.

### Deadline reminders and the teacher summary

Mathion now sends three new emails about mini-projects:

- **Report due soon.** Three days before the deadline students see, every
  member of a group that has not handed in a report gets a reminder. A group
  whose last report was rejected is asked for a new one.
- **Revised report due soon.** Two days before the resubmission deadline, the
  members of a group whose report needs a revision get a reminder if the
  revised report has not arrived.
- **Mini-project deadline passed.** Soon after the deadline students see, the
  run's teachers get one email for it: the groups that had not handed in by
  then, the groups whose report was rejected and that have sent no new one, how
  many groups handed in on time, how many reports wait for an evaluation, and
  how many students have no group.

Students are never reminded of a hidden hard deadline. A reminder goes only to
students on their current run, and it is checked again just before it is sent:
a group that has handed in meanwhile gets nothing. When a deadline is moved, the
students who still have to hand in get a new reminder, unless the new date is
6 hours away or less; it says the deadline has moved to those who had an email
with the old date. A student who has just had an email naming the date gets no
separate reminder.

The email "New mini-project" now names the date the report is due, and "New
evaluation" names the date a revised report is due when it asks for one; a date
that has already passed is left out.

Every deadline in an email is in the site's time zone. Choose it in
**Settings** after the update (Set up asks for it too, next to the site name).
Until it is set, emails show deadlines in UTC and say so.

The update adds one database change; `mathion update` applies it. Going back to
an older Mathion needs the backup that `mathion update` makes first.

### Disabled accounts on the Roster

- The Roster tab of a run shows "disabled" beside the email of a student whose
  account a superuser has disabled. Before, only the Progress tab showed it.
- Who may disable an account has not changed: only a superuser, in the panel.

## v0.9.0 — 2026-12-18 · CLI cli-v0.11.4

### Picture first in the drag-and-drop editor

A drag-and-drop question now starts from its picture. A new question shows an
empty picture box with a Choose picture… button, and zones and items can be
added once the board has a picture. The picture's file name and Change
picture… sit under the picture, and the editor calls it "picture" throughout.
Removing the picture also removes its zones; the items stay, and the editor
says what will go before it removes anything. The zone and item lists show
their frame even when they are empty.

Text actions such as Change picture…, + Add zone, + Add item and + Add block
are now underlined across the app, so they read as clickable.

Smaller changes:

- The board dialogs (item, zones, settings and picture) handle a picture
  removed or changed meanwhile. After a Save refused because the board changed
  elsewhere, an open dialog shows the latest values.
- A board without a picture, such as an Open edX import whose picture was
  missing, keeps a usable shape between 1:2 and 3:1 in the editor and in Live
  preview, so Choose picture… always fits.
- In Arrange zones, a note about typed numbers goes when the zone is moved or
  resized, and stays while it is still true.
- On a run's Roster tab, the Full name column takes about a third of the
  table, so a usual name fits on one line.
- After a failed Add question, the quiz editor puts the focus back in place.

The update has no database change.

## v0.8.0 — 2026-12-16 · CLI cli-v0.11.3

### Drag-and-drop questions

A quiz can now have a fifth kind of question: drag and drop. The author adds a
background picture with a short description, draws zones on it and writes the
items, short texts that can hold formulas. Each item names the zones where it
is correct; an item with no zone is a decoy. An item can have a message when
right and a message when wrong. Board settings choose one item per zone or any
number, and whether zone labels and borders show. Zone labels are always read
aloud to screen-reader users, even when hidden.

Students drag the items onto the picture, or pick an item and then a zone with
a click or the keyboard. Each item placed in one of its correct zones earns a
point, and each decoy placed takes a point away; the score never goes below
zero.

The Open edX import brings Studio's drag-and-drop problems over as
drag-and-drop questions. An item that is a picture in Studio becomes a text
item with the picture's description, and the import report says so. A problem
that uses Studio's own generated background gets that picture drawn at import.

Smaller changes:

- In the quiz editor, a dialog clicked while an answer is saving opens after
  the save. If the save is refused because someone changed the quiz, the
  dialog does not open, and the question about the refusal gets the focus.
- Discarding an unfinished Open edX import keeps the draft when another admin
  has added a file to it.
- An Open edX page with a very long number reference keeps the rest of its
  text.

The update adds one database change for the new question type; `mathion
update` applies it.

## v0.7.0 — 2026-12-11 · CLI cli-v0.11.1

### Change your own name; emails beside names for teachers

Everyone who signs in can now set or change their own name: click your name at
the top of the page (or your email address, if you have no name yet). A name
can be changed but not removed. A name with no letter or digit, for example
only dashes or invisible characters, counts as no name. The superuser panel is
the exception: the name at its top is not a button, and names are changed on
its Users page.

When a teacher adds students from a list, a name in the list is used only for a
student who has no name yet, so a name a student chose stays.

Inside a course version, the bar at the bottom now has only Archive. Disable,
Enable and Delete are on the course's versions page, in the version's row.

Where teachers see a person by name alone, the email now shows too: as a tooltip
on the student's name in the progress grid, and as a line under the name in the
item dialog and on the submission and evaluation cards. The CSV from a run's
Submissions tab has these emails in two new columns,
`latest_submission_by_email` and `latest_evaluation_by_email`.

## v0.6.0 — 2026-12-10 · CLI cli-v0.11.0

### Backticks make code in answer choices

An answer choice can now hold code, as question text can: `` `df$a` `` shows
`df$a` as code, and the dollar signs inside it no longer start a formula.
Before, backticks in a choice were plain characters, so `` `df$a` and `df$b` ``
turned the text between the two dollar signs into a formula.

A choice still has no other Markdown. For a literal backtick, write `` \` ``.
Choices imported from Open edX from this version on keep their backticks as
plain characters.

Existing choices, including ones imported from Open edX before, keep their
current look until they are saved again, their block is published, or their
version is duplicated or uploaded from an archive; then a pair of backticks
shows as code.

### The server log says why a panel link stopped working

A link from `sudo mathion panel` stops working after 30 minutes without use,
when the command is run again, or when a superuser signs out. It also does not
open while you are signed in as an account that is not a superuser. Until now
the panel then only said the link was not valid or had expired, and nothing
showed which of these happened.

From this version on, the app writes a line to its log when such a link is
opened, or when a sign-out closes it, without the link itself:

- `Superuser panel link expired: made … s ago, idle … s (limit 1800 s); it is removed.`
- `Superuser panel link not found: unknown, replaced by a newer link, or already removed.`
- `Superuser panel link opened by an account that is not a superuser.`
- `Superuser panel link closed by a superuser sign-out.`

Read them with `sudo mathion logs app`.

### Backups dated in the future are kept aside

A backup's name carries the date and time it was made. If the server's clock was
once ahead, or a backup was copied in from a machine whose clock was, that name
is dated in the future. Until now such a backup counted as the newest forever:
every successful `mathion update` kept it among the 3 newest, so a real backup
was deleted in its place, and `sudo mathion restore --latest` picked it.

From this CLI on, a backup dated more than an hour later than the server's clock
is set aside:

- `mathion update` does not delete it and keeps the 3 newest of the other
  backups. After the update it lists each such file, so you can check the clock
  and delete the file yourself if you do not need it.
- `sudo mathion restore --latest` skips it and restores the newest of the other
  backups. It lists each skipped file; to restore one of them, give its path:
  `sudo mathion restore <path>`.

The same happens when the server's clock is more than an hour behind: recent
backups made while the clock was right, or copied in from another server (for
example to a new server), are then set aside too. Nothing is deleted, but
`restore --latest` restores an older backup, so set the clock right first and
read the list it prints.

Once the server's clock comes within an hour of a backup's date, the backup
counts again like any other.

## v0.5.0 — 2026-12-03 · CLI cli-v0.10.0

### A successful update keeps the newest 3 backups

Every `mathion update` makes a backup in `/var/lib/mathion/backups` before it
updates the database. Until now nothing deleted them, and the update ended with
"prune old backups manually".

From this CLI on, a successful update keeps the 3 newest backups in that folder,
counting the one it just made, and deletes the older ones. It lists each file it
removed. A failed or rolled-back update deletes nothing, and `mathion backup`
and `mathion restore` never delete backups themselves. A backup made with
`sudo mathion backup` lands in the same folder, so it counts among the 3 and a
later successful update can remove it.

Before the first update with this CLI: if that folder holds an older backup you
want to keep, copy it somewhere else first. That first successful update removes
every backup beyond the newest 3. A copy made with
`sudo mathion backup --out <path>`, or any file outside the folder, is never
touched.

The update says this before it starts, also with `--yes`.

When two backups were made in the same second, the one whose name ends in `-2`
is the newer one. `sudo mathion restore --latest` now uses the same rule, so it
still picks the right one after the folder was copied to another disk.

### Quieter install, HTTPS and self-update

`sudo mathion install` and `sudo mathion tls enable` no longer print Docker's
download and start-up progress or the database migration log. Install shows one
progress line while it starts Mathion, and `tls enable` one while it turns on
HTTPS. Docker's own output appears only when a step fails.

`sudo mathion tls enable` now waits for the certificate, up to 2 minutes, the
way install does, and then says whether HTTPS works yet. A script that runs it
may take that much longer. Pressing Ctrl-C during the wait stops the command;
HTTPS stays turned on, and running the command again checks the certificate.

`sudo mathion self-update` prints the version change once.

## v0.3.0 — 2026-11-26 · CLI cli-v0.9.0

### Maths typesetting: existing formulas typeset when their content is edited and saved

From this release, `$…$` and `$$…$$` in pages, quiz questions, explanations,
answer choices, version info and mini-project assignments are shown as typeset
formulas (MathML in the STIX Two Math font).

Content saved before the update keeps its stored HTML until it is saved again.
Its formulas show as LaTeX source: in pages, questions, explanations,
version info and assignments mostly without the dollar signs (an inline
`$$…$$` shows one on each side), and in answer choices with them.

- Pages, questions, explanations and choices typeset when they are edited and
  saved, in a published version too. An unchanged field is not saved again.
- Cloning or publishing a version re-renders every field of that version.
  Version info cannot be edited once a version is published, so in a
  published version it typesets only in a clone (or, while no student is
  enrolled, after a revert and a new publish). A run shows the version it was started on, so a clone helps
  only runs on the new copy.
- Mini-project assignments belong to a run and typeset when they are edited
  and saved. An assignment that already has a submission is locked, so it
  keeps its source in that run.

In answer choices, a dollar pair now reads as a formula: `df$a and df$b`
becomes one. Write `\$` for a literal dollar sign. Backticks do not protect
it: choices have no code spans. A backslash before punctuation is now an
escape too: `a \* b` shows as `a * b`.

### Releasing the panel's Branding: image first, then the CLI

The Branding slice adds a page to the superuser panel (spec
`docs/superpowers/specs/2026-11-05-superuser-branding-design.md`) and a way
back from the server: `mathion branding reset` (D15). The CLI command runs
`python -m mathion.superuser branding-reset` inside the app container, so it
needs an image that has that subcommand. Against an older image it says:
"This server's Mathion is too old for branding reset: run `mathion update`
first."

The order is the Settings slice's (`settings-release-order.md`). If Settings
hasn't been released yet, both slices ship in one release: follow these steps
once, and tell operators what both notes say. Every step runs on `main`, after
the Branding branch is merged and pushed. The tags below are examples, the
same as the Settings note's for a shared release; if Settings has shipped
already, use the next free ones.

1. **Push the image tag first:**

   ```bash
   git switch main
   git tag v0.3.0 && git push origin v0.3.0
   ```

   `release.yml` builds and pushes `ghcr.io/svkucheryavski/mathion:v0.3.0`.
   Wait until its run on GitHub's Actions tab is green.
2. **Raise the CLI's image pin to that tag**, in two places:
   - `APP_IMAGE` in `.github/workflows/release-cli.yml` (the goreleaser step's
     `env`);
   - the `app_version` default in `.github/workflows/amd64-smoke.yml`.

   Then commit and push them to `main`:

   ```bash
   git add .github/workflows/release-cli.yml .github/workflows/amd64-smoke.yml
   git commit -m "chore(release): the CLI installs v0.3.0"
   git push origin main
   ```
3. **Tag that commit with the next CLI tag:**

   ```bash
   git tag cli-v0.9.0 && git push origin cli-v0.9.0
   ```

   `release-cli.yml` builds, signs and publishes it for curl|sh as usual.
4. Optionally run the amd64 smoke workflow against the new CLI and image.

#### What to tell operators

Upgrade the CLI, then update Mathion:

```bash
sudo mathion self-update

sudo mathion update
```

- The superuser panel gains a Branding page: the site name, a logo, a tab
  icon and the colours. Nothing changes until a superuser saves something
  there.
- If a colour theme ever makes the panel hard to use, `sudo mathion branding
  reset` removes the colour changes; `--all` also resets the site name, logo
  and tab icon.
- **With an older CLI** (for example after `mathion update --version …`
  from a CLI released before this one), the same way back works by hand:

  ```bash
  sudo docker compose -p mathion_prod -f /etc/mathion/docker-compose.yml \
    --env-file /etc/mathion/.env exec -T app python -m mathion.superuser branding-reset
  ```

  Add `--all` at the end to reset every branding item.

The release itself is the maintainer's step; nothing here is automated.

### Releasing the panel's Settings: image first, then the CLI

The Settings slice raises the largest upload to 50 MB (spec
`docs/superpowers/specs/2026-11-04-superuser-settings-design.md`, D11c). The
bundled HTTPS proxy now allows 60 MiB (`MAX_SIZE: "60M"` in
`docker-compose.prod.yml` and the CLI's embedded copy). It used to allow
25 MiB.

A plain `mathion update` or `mathion install` deploys the image tag baked into
the CLI (`APP_IMAGE`), together with that CLI's compose file. So the order
matters. Every step runs on `main`, after the Settings branch is merged and
pushed. The tags below are examples: use the next free ones.

1. **Push the image tag first:**

   ```bash
   git switch main
   git tag v0.3.0 && git push origin v0.3.0
   ```

   `release.yml` builds and pushes `ghcr.io/svkucheryavski/mathion:v0.3.0`.
   Wait until its run on GitHub's Actions tab is green.
2. **Raise the CLI's image pin to that tag**, in two places:
   - `APP_IMAGE` in `.github/workflows/release-cli.yml` (the goreleaser step's
     `env`);
   - the `app_version` default in `.github/workflows/amd64-smoke.yml`.

   Then commit and push them to `main`:

   ```bash
   git add .github/workflows/release-cli.yml .github/workflows/amd64-smoke.yml
   git commit -m "chore(release): the CLI installs v0.3.0"
   git push origin main
   ```
3. **Tag that commit with the CLI tag** (the next after `cli-v0.8.0`):

   ```bash
   git tag cli-v0.9.0 && git push origin cli-v0.9.0
   ```

   A tag on an earlier commit would ship a CLI that still installs the old
   image. `release-cli.yml` builds, signs and publishes it for curl|sh as usual.
4. Optionally run the amd64 smoke workflow against the new CLI and image.

Then a plain update brings the new image and the 60M proxy together.

#### What to tell operators

Upgrade the CLI, then update Mathion:

```bash
sudo mathion self-update

sudo mathion update
sudo mathion version          # shows the new CLI tag and the new image tag
```

Run `sudo mathion version` before `mathion update` too: if it still shows the
old CLI, the upgrade didn't happen, and `mathion update` then says there is
nothing to do.

- Your email, upload and sign-in settings are copied once from `.env` into
  the panel's Settings. From then on the panel decides. Startup names any of
  those keys that `.env` still sets, in one INFO line in
  `sudo mathion logs app`.
- Nothing is removed from an existing `.env`.
- The upload limit stays where it was (20 MB unless `.env` said otherwise)
  until a superuser raises it in the panel. A value above 50 MB becomes 50 MB;
  the update prints a `site-settings:` line for each value it changed or
  dropped.
- Running `mathion update --version <tag>` from an **old** CLI deploys the new
  image with the old 25 MiB proxy. If the panel's limit is then raised above
  25 MB, bigger files are refused by the proxy, and Mathion says "This file is
  over the server's upload limit." Upgrading the CLI and running
  `mathion update` fixes it.
- An old CLI's bundled proxy (`mathion tls`) also lacks the new timeouts:
  until the CLI is upgraded and `mathion update` is run, a slow email test gets
  a 502 after 5 seconds, and a large upload or download is cut off at 30
  seconds.
- Restoring a backup taken before this update, with the old image, needs the
  old email keys still in `.env`: with `MATHION_EMAIL_MODE=smtp` and those
  keys removed, the old image refuses to start.
- On the manual docker-compose path there is no `mathion self-update` or
  `mathion update`: set `MATHION_VERSION` to the new tag, pull the image and
  run the migration yourself, as "Upgrade on the manual docker-compose path"
  under Operations in `docs/self-hosting.md` says. The migration prints the same
  `site-settings:` lines there too.
- With your own proxy in front of Mathion (not `mathion tls`), raise its body
  limit first (reproxy `--max`, nginx `client_max_body_size`) to a little more
  than the largest file you'll allow, then raise the limit in the panel. Raise
  its timeouts too (reproxy `--timeout.resp-header=30s --timeout.write=15m`,
  as in `docs/self-hosting.md`), or a slow email test and a large upload are cut off.
- A course archive upload keeps each file whatever this site's limit is, and a
  file in an archive can be up to 55 MB. So that every archive Download makes
  uploads again, let your own proxy allow request bodies of at least 56 MB
  (the bundled proxy allows 60 MB).

The release itself is the maintainer's step; nothing here is automated.

### Easier install: `mathion install` asks, installs Docker and turns on HTTPS

From this release, the one-line installer offers to set Mathion up right away,
and `sudo mathion install` asks for the site address and the admin's email when
`--domain` or `--admin-email` is missing. At the end it prints the first
sign-in PIN, or the exact next step. `sudo mathion panel` prints the admin
panel link.

What changes for scripts written for an older CLI:

- `mathion install --yes --domain … --admin-email …` now installs Docker and
  Docker Compose from Docker's signed packages when they are missing (Ubuntu
  22.04 or later and Debian 12 or later), and sets Docker to start at boot.
- `--yes` now also turns on the bundled HTTPS proxy (`mathion tls`) with a
  Let's Encrypt certificate. Add `--no-tls` to keep the old behaviour, for a
  server behind your own HTTPS proxy.
- Without `--yes` and without a terminal, nothing is asked: HTTPS stays off,
  and a missing Docker stops the install with a message.
- Running `mathion install` again on an installed server with HTTPS off asks
  about HTTPS again (or, under `--yes`, turns it on unless `--no-tls` is given).

The full flow is in `docs/self-hosting.md`, "Self-hosting with the `mathion` CLI".
