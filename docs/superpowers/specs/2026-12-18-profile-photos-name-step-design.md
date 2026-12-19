# Profile photos + first-sign-in name step — design

Backlog round 4, item 5 (backlog items `profile-photos` and `first-sign-in-name-prompt`). Owner decisions of
2026-12-18 are marked **(owner)**; my calls are marked **(my call)**; open questions for the owner are marked
**(owner question)** (both answered 2026-12-18).

## 1. Why

- Many accounts are made from an email only (an enrolment list, a teacher invite). Until the person types a
  name, teachers see an email where a name belongs. The April design (§3) asks every new person for a name at
  first sign-in, with an optional photo; nothing asks today.
- Photos help a teacher recognise students and students recognise their teachers and group. Only an unused
  `users.photo_url` column exists; there is no upload, storage or display.

## 2. Goals, non-goals

**Goals**
- A person with no name is asked for one before anything else, and may add a photo on the same screen.
- Anyone can add, replace or remove their own photo later.
- Photos show where people already appear (section 6), and only to people who see that name there (section 5).
- The superuser can remove anyone's photo.

**Non-goals**
- No course admins on the student's course page **(owner)**; a backlog item keeps April's line (section 9).
- No photos in the course admins dialog, the superuser's Courses page or own panel header, CSV exports or
  import dialogs.
- No drag-to-frame cropping **(owner)**: the middle square is used.

**Anti-goals**
- A photo reaching anyone who would not see that person's name in the app. User ids are small numbers that
  already appear in responses, so the rule of section 5 is the real boundary, not hidden addresses.
- A photo's hidden blocks (Exif with GPS location and camera details, comments, thumbnails) being stored or
  served. The pixels themselves are the person's own picture and are not inspected.

## 3. Approaches

- **A. Bytes in the database, sent by one checked address (recommended).** A small JPEG per person in its own
  table; `GET /api/users/{id}/photo` checks access first. Deleting an account deletes its photo in the same
  transaction, nothing can drift between a file and its row, and the logo upload already stores bytes this way
  (`site_branding_images`). Backups need no change (the database dump holds it).
- **B. Files under the asset folder (April's `/assets/users/{id}.jpg`), same checked address.** A failed
  write can leave a file without its row or the reverse. Backups already include the folder.
- **C. Open links with no check.** Ruled out: anyone could fetch anyone's face by counting ids.

**(owner, 2026-12-18)** A: the database table replaces April's storage place (`/assets/users/{id}.jpg`).

## 4. The name step at first sign-in

**When (owner: required).** The app's guard (the effect in `App.svelte`) sends a person to
`/welcome?next=<where they were going>` when all of these hold:
- `session.user` is set and its `full_name` is empty;
- the matched route has `auth: true` (this already leaves out `/login` and every `/superuser/...` route, and a
  path with no route, such as the not-found page);
- the page is not a live preview tab (`isPreviewDocument()`, not the path check);
- the path is not `/welcome` itself.

The decision is one derived value shared by rendering and navigation: while the redirect is due, the app shows
its loading state instead of the matched page and hides the header, as on `/welcome`, so a protected page never mounts and starts its requests first.
It navigates with `{ replace: true, force: true }`, like the sign-in redirect, so Back does not loop. The
superuser using the app without a name gets the step too; the superuser panel does not (its routes are
`auth: false`).

**The page.** `/welcome` is a route with `auth: true`. The app header is hidden there (its links and the name
button would lead back to the step); the footer stays. Works at 400px (students use phones).
- Heading "Welcome to <site name>". Text: "Enter your name as your teachers should see it."
- A Name field with exactly the "Your name" dialog's rules and messages (the server's `OwnNameUpdate`: trimmed,
  1–200 characters, at least one letter or digit, no line breaks or tabs; an empty field answers "Enter your
  name").
- The optional photo part (section 7).
- Continue (always focusable, as in the name dialog) and a "Log out" text action (log out, then go to `/login`).

**On opening (my call).** Once, at mount and not as a reactive effect, the page re-reads `GET /api/auth/me`.
If the answer is another person than the page's `session.user` (someone else signed in from another tab), the
page reloads in full, so no course data, quiz drafts or photos of the previous account stay in memory.
Otherwise it sets `session.user` to the answer (a stale tab). If the person already has a name (Back button, bookmark, a second tab), it then replaces the address with `next`
at once; without the update the guard would send a stale tab straight back. If that read
answers 401, the page hands it to the sign-in redirect (to `/login` with this page as `next`), under the
one rule for late answers below; any other
failure shows the form. A reactive redirect would leave the page between saving
the name and saving the photo.

**Continue.**
1. Waits while a chosen photo is still being prepared.
2. Saves the name (`PATCH /api/auth/me`), unless it was already saved unchanged by an earlier Continue, and puts
   the server's answer into `session.user` at once (so "Skip photo" leaves with a named user).
3. Saves the photo if one was chosen (section 8), and puts that answer into `session.user`.
4. Goes to `next` with replace, so Back never lands on `/welcome` again.

Every own-profile write (name, photo, photo removal) names the account it is meant for (`?for=<user id>`, the
id the page or dialog opened with). `for` is required on these routes (nothing else calls them). The server answers 409 with the
error code `other_account` and "You are signed in as someone else now." when it differs from the signed-in
account, so a sign-in in another tab between two steps cannot put a photo on the
wrong person. On that code (and only that one) the page or dialog reloads the whole app in full, for the same reason
**(my call)**.

The reload must not be cancellable, since unsaved-work guards (quiz drafts, the editor's dirty guard) ask
"leave this page?" on a reload. So an account switch first shows a blocking loading state in place of the
whole app (every editor dirty guard unmounts and removes its listener), clears all in-memory quiz drafts with
`clearAllDrafts()` (which also makes any quiz send still running drop its draft instead of restoring it), and,
once the loading state is on screen (`await tick()`), reloads the same address. While that switch is under way, the app's global "signed out" handler
(`main.ts`) ignores any 401, such as a quiz send failing in the background, so nothing can navigate to
`/login` before the reload. It does not clear `session.user`: that would start the sign-in redirect and
reload onto `/login`. This applies to the opening
read's account check as well. Log out stays usable while a save runs; answers that arrive after the person left the page are
not written into the session. **One rule for late answers.** A session number goes up at every sign-in and sign-out (raised in `verifyPin`,
in `clearSession()`, which both Log out and the 401 handler use, and in `logout()`).

**Log out (my call).** One shared `logout()` for the header, the panel and the welcome page: it sets a shared
`loggingOut` state and raises the session number first; while that state is set the app renders only its
blocking loading state (no header, no page, no panel, no sign-in form) and the App guard does nothing. It then
sends the logout request; when that settles, success or failure, it runs the local clean-up (`clearSession()`,
course, toasts, drafts), replaces the address with `/login` and releases the state. So nothing signed-in can be
used while Log out runs, no answer during it counts as current, and no sign-in can start until the logout
request has settled; the local clean-up runs whatever its outcome.

**Every late 401, not only the profile's (my call).** The same gap exists today for any request: a quiz answer
still being sent during Log out can come back 401 after the next sign-in and sign that person out. So the
session number lives in the small `lib/events.ts` module, every sender of the "signed out" signal (`api.ts`,
`assets.ts`, `runAssets.ts`, `evaluations.ts`, `studentMiniProjects.ts`) reads it when its request starts and
passes it along, and the signal is ignored when the number has changed or a Log out or account switch is under
way. The profile requests keep their own stricter rule above. The welcome page reads it when it mounts,
and the "Your profile" dialog when it opens. Every request they send (the opening read, the name, the photo,
the photo removal) uses `skipAuthRedirect`. After every await (photo preparation included), the page or dialog
first checks that it is still on screen and that the number is unchanged; if not, it stops there: no further
write, no session update, no 401 redirect, no account-switch reload, no navigation. Only while both hold does a
401 go to the app's sign-in redirect and a 409 `other_account` start the account switch. A late answer from an
older session therefore can neither sign out nor reload the person who signed in after it, and a Continue
interrupted by Log out and a new sign-in sends nothing more.

**`next` (my call).** Welcome keeps `safeNext`'s checks (same origin, decoding) and adds its own: the value
must start with exactly one `/` (not `//`) both before and after the path is normalised (`/x/..//y` becomes
`//y`), a value that cannot be decoded or matched counts as empty, and the route the normalised path matches
must not be the sign-in or the welcome page, whatever its query, fragment or trailing slash. The sign-in page's
`afterLogin` uses the same shared check: today `/login?next=/x/..//y` normalises to `//y`, the history call
throws and the sign-in ends in an unhandled error. Anything else, an empty value or `/` means the person's default landing page
(`defaultLandingPath`). The superuser panel's own return path is not touched.

If the photo fails after the name saved, the person stays on the step with the photo error and the name kept.
Continue retries the photo; "Skip photo" goes on without it.

**Server.** No server-side block: the step is a page, not an access rule **(my call)**. A name the superuser
clears later takes effect at the person's next page load, when the session is read again.

## 5. Who sees whose photo (the access rule)

`GET /api/users/{id}/photo` answers only when viewer V may see person P's photo. The rule follows exactly where
the app shows P's name to V today **(owner: the four places in section 6)**.

Terms, for a run R:
- **runstaff(R)**: the existing `is_run_admin_or_teacher` gate that every teacher view uses: the superuser, the
  main admin of R's course, and the run's teachers (a co-admin counts only when they also teach R).
- **students(R)**: the run's students (RunStudent rows).
- **listed work of R**: submissions to a mini-project of R whose block is published (what the teacher
  dashboard lists).
- **visible work of R for V**: submissions of V's group to a mini-project V may open today, with the full check
  of the student mini-project page: run published, mini-project published, its block published and in R's
  version.
- **V's current run**: for each course, the run the student pages show: the same selection as
  `_resolve_student_run` (active enrolment, version not disabled, published run, latest start date then highest
  id), shared as one helper and not written twice. A student of an unpublished run, an inactive enrolment, a
  disabled version or a second older run sees no names there, so no photos.

V may see P's photo when any of these holds:
1. V is P.
2. V is in runstaff(R), and P is in students(R), is a teacher of R, or submitted or evaluated listed work of
   R. *(Roster, progress, side panel, submission cards, Teachers tab.)*
3. R is V's current run, and P is a teacher of R whose account is not disabled and who has a name. *(The course
   page Teachers card, which leaves out disabled and nameless teachers.)*
4. R is V's current run, V is in group G (disabled groups included), and either P is in G and V may open at
   least one mini-project of R, or P submitted or evaluated visible work of R for V. *(Group members and the
   submitter and evaluator lines, which show only on a mini-project page; a person named only on a hidden
   mini-project stays hidden.)*

The superuser sees photos in the app through clause 2, like the names. The superuser panel's Users page, which
lists every account, uses its own address, `GET /api/superuser/{token}/users/{id}/photo`, guarded like the
rest of the panel (`require_superuser_panel`), so a superuser session without the panel token reaches no more
than the app shows.

Otherwise the answer is **404**, the same as for a person with no photo, so the address reveals nothing. Not
signed in: 401. A disabled viewer has no session. Disabling an account keeps its photo.

## 6. Where photos show

A round photo before the name; the drawn silhouette when there is none, or when the picture fails to load. The
image is decorative (`alt=""`): the name beside it is the label. `Avatar.svelte` gains `src` and `size`
(24px by default; 20px in the progress grid and inside running text); the Teachers tab moves from 28px to 24px.
Photos load lazily (`loading="lazy"`, `decoding="async"`), so a 200-student roster fetches only what is on
screen.

| Viewer | Place | Data source (gains `photo`) |
|---|---|---|
| everyone | app header, own name button | `/api/auth/me`, verify-pin, name save |
| teachers, admins | run roster rows | `GET /api/runs/{id}/students` |
| teachers, admins | progress grid student column; side panel title | dashboard progress; student items |
| teachers, admins | submission cards (submitter, evaluator) | dashboard group submissions |
| teachers, admins | run Teachers tab (replaces the silhouette) | `GET /api/runs/{id}/teachers` |
| students | course page Teachers card | `GET /api/courses/{slug}/my-teachers` (already objects; the store keeps them instead of names) |
| students | mini-project page group members (20px, in the sentence) | student mini-project |
| students | submission history: submitter, evaluator (20px, before the name) | student mini-project |
| superuser | Users page rows; Edit dialog | panel users |

Each person object gains `photo: string | null`: `/api/users/{id}/photo?v=<hash>` (on the panel's Users page,
the panel address) whenever the person has a photo, else null. Every surface names only people section 5 allows;
the one exception (a thread URL opened directly on an unpublished block) answers 404, so the silhouette shows. `UserResponse` replaces `photo_url` with `photo`. Where a
name is a joined string today (the evaluator line on the teacher's cards), it is split so the photo can sit
before the name. An evaluation just saved, before the list reloads, uses the session user's own photo.

## 7. Choosing a photo (browser)

- "Choose photo" opens the file picker (`accept="image/*"`; on an iPhone a HEIC photo arrives as JPEG). A file
  over 25 MB is refused with "Choose a photo under 25 MB.".
- The browser loads the picture as an `<img>` (which applies the photo's rotation) and refuses one over about
  60 megapixels with "This picture is too large. Choose a smaller photo.", so a huge picture cannot crash a
  phone's tab.
- It fills a 256×256 canvas white (a transparent PNG must not turn black), draws the middle square into it
  (**owner**: auto centre square; smaller pictures are enlarged) with high-quality smoothing, and encodes a
  JPEG at quality 0.85. Drawing it again drops the photo's hidden data.
- A picture the browser cannot read, an SVG, a failed encode, or an encode that is not `image/jpeg` (a browser
  without a JPEG encoder answers PNG): "This picture can't be read. Choose a JPEG or
  PNG photo."
- A round preview shows before anything is saved, with "Choose another" and "Remove".
- **(owner, 2026-12-18)** The sentence under the photo: "People in your courses can see this photo:
  your teachers, your group, and, if you teach, your students."

## 8. Server: storing, sending, removing

**Storage (owner: approach A).**
- New table `user_photos`: `user_id` (primary key, references users with ON DELETE CASCADE in the migration,
  since account deletion is a plain SQL delete) and `data` (the JPEG bytes).
- `users.photo_url` is replaced by `users.photo_hash` (the existing `short_hash`, 16 hex characters; null
  without a photo). Nothing ever set `photo_url`; the migration drops it.

**Upload.** `POST /api/auth/me/photo` with the raw JPEG as the body (`Content-Type: image/jpeg`) **(my call)**.
Refused with 422 and a plain message unless:
- it is a baseline JPEG with one scan, the kind both browsers' canvas makes: it starts with the start marker,
  every segment up to the scan is well formed, the frame is SOF0, and the scan runs to the end marker with no
  marker inside it but restart markers (fill bytes `FF FF` before a marker are allowed, as the existing reader
  allows), and nothing follows the end marker;
- its frame is square, between 64 and 512 pixels a side.

Before the scan only DQT, DHT, DRI, SOF0, APP0–APP15 and comment segments are allowed; any other marker is
refused. The server then drops every APP1–APP15 and comment segment, replaces APP0 with a plain 16-byte JFIF
header (an APP0 can carry a thumbnail picture), keeps DQT, DHT, DRI, SOF0 and the scan **(my call)**, and runs
the same check again on the rewritten bytes before saving them. Browsers add them
on their own (probed 2026-12-18: Chrome's canvas JPEG carries APP2, a colour profile; WebKit's carries APP1 and
APP13), so refusing them would refuse every upload. Dropping them keeps no Exif, location or comment block, even
from a hand-made request.

The server does not decode the picture **(my call)**: that needs an image library (no new packages) or a JPEG
decoder of our own, out of proportion here. The segments are checked against each other without decoding
(added in Task 1 review): sampling 1–4 with at most 10 blocks per unit, unique component ids rewritten to 1, 2, 3,
one scan over every component in frame order, Huffman tables 0–1 that fit (libjpeg's check), each table defined
once, and exactly the tables the frame and scan use. Known limit: table values and scan data are not inspected,
so a hand-made upload can keep about 1 KB of its own bytes there, as unlabelled table data no metadata reader
shows. It is served only
as `image/jpeg` with nosniff and a sandbox policy, only to people allowed to see that person's photo, and it is
that person's own upload. The hash is taken after dropping. It saves the row and the hash in one transaction and
answers the updated `UserResponse`.

A body over 200 KB is refused with 413, by the raw-body reader `capped_body` (now in `olx_import.py`), moved to
a shared module and given a limit and a message ("The photo is too large."): a declared size at once, an
undeclared one as soon as it passes the limit. As in the OLX routes, the session is checked first and the database
connection is released while the body streams; the handler stays a plain `def`. After the stream the handler
reads the session again from its cookie token (`validate_session`, which also refuses a disabled account), then
compares `?for=` before saving. The stream loop runs under a 30-second timeout and answers 408 "The upload took
too long." when it passes **(my call)**; a client that disconnects answers 400, as `capped_body` does now.

**Remove.**
- `DELETE /api/auth/me/photo` for one's own photo.
- `DELETE /api/superuser/{token}/users/{id}/photo` for the superuser: a "Remove photo" action in the Users page
  Edit dialog (one shared Edit dialog, opened per row) with the usual inline confirm, applied at once. It locks
  the account row like the other panel writes. Both answer the updated person; the dialog and the row show the
  answer's photo without losing name or email edits not yet saved.

**Send.** The app address checks access and that a photo exists first, then:
- `Content-Type: image/jpeg`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox`;
- `Cache-Control: private, no-cache`, `Vary: Accept-Encoding` and a weak ETag from the hash; a matching
  `If-None-Match` (the shared `http_cache.matches`, `*` included) answers 304 with the same headers, as the
  branding files do. A browser may keep a copy but asks each time, so a removed photo, a sign-out or a lost
  right refuses the next request **(my call; a year-long cache would keep serving a face the viewer may no
  longer see)**. A picture already on screen stays until the page changes;
- the route's own 404 carries `Cache-Control: no-store`.

The panel address checks the panel token, then sends the same type, nosniff and sandbox headers. Its caching
is left to the panel's middleware, which makes every `/api/superuser/` answer `no-store` and `no-referrer`, so
the token-bearing address is never stored and the Users page downloads its photos again on each visit.
Accepted: the panel is used rarely, by one person.

The `?v=<hash>` in the address still changes with the photo, so a page that reloads its list shows the new
face; after one's own change or removal, and after the superuser's removal, the page replaces its local
references from the answer.

## 9. Changes elsewhere

- The "Your name" dialog becomes "Your profile": Name, plus the photo part of section 7. Save is allowed when
  only the photo changed; a new photo or a Remove is saved at Save; a photo failure after the name saved keeps the dialog open
  with the error. The header button's hidden label becomes ", your profile".
- Accounts the superuser deletes lose their photo with them. The photo table does not block a deletion.
- New backlog item `late-auth-answers-outside-the-app-rule`: the superuser panel's own 401 callback and a PIN
  verification that outlives Log out, both older and rare, left out of this item **(my call)**.
- New backlog item `course-admins-on-student-course-page` (worth: later): April's course admin names and photos
  on the student's course page, left out by the owner on 2026-12-18.
- The backlog items `profile-photos` and `first-sign-in-name-prompt` are removed in the commits that land them.

## 10. Tests and checks

- Server:
  - the access rule, one test per clause, each "yes" and each "no":
    - refused: a co-admin who does not teach the run; the superuser without the panel token, asking for an
      account no run shows; a teacher of another run of the same course; a main admin of one course who teaches
      a run of another course, asking for a student of a different run of that other course; a student asking
      for an admin who did not evaluate their group; a student of another group or of a run without groups; a
      student whose run has no visible mini-project, asking for a classmate; an evaluator or submitter named
      only on a hidden mini-project (unpublished, or its block unpublished); the teacher of a run the current-run
      selection did not pick (two published runs, also with the same start date; a run on a disabled version); a student of an unpublished run;
      an inactive enrolment; a disabled or nameless run teacher seen by a student;
    - allowed: a co-admin who also teaches the run; the teacher of the picked run when the student is enrolled
      in version A and rostered on a published run of version B; a submitter who has left the group; the superuser as an evaluator; an evaluator since removed as
      a run teacher, seen by a student of the evaluated group; a disabled group's members.
  - the 404 that matches "no photo", and its `no-store`;
  - upload checks:
    - accepted: the two probed layouts, Chrome `e0 e2 db db c0 c4×4 da` and WebKit
      `e0 e1 ed c0 c4×4 db db dd da` (a restart interval, restart markers in the scan);
    - refused: size (413); missing start or end marker; bytes after the end marker; progressive or multi-scan;
      an `FF` in the scan followed by anything but `00`, a restart marker or the end marker; non-square; too
      small; too large; a reserved marker before the scan (for example `FF F0`);
    - stored: APP1, APP2, APP13 and comment segments dropped, an APP0 with a thumbnail replaced by a plain one,
      the hash taken after;
  - remove (own, superuser); a write naming another account answers 409; a slow body answers 408; a session
    revoked or an account disabled while the body streams is refused;
  - header policies: the app address (no-cache, Vary, ETag, 304) and the panel address (no-store);
  - cache headers and 304 (including `*`); account deletion removing the photo.
- Frontend:
  - the guard: a nameless person goes to `/welcome` with `next`; not on `/login`, `/superuser`, a preview tab,
    or `/welcome` itself;
  - the page: its opening read updates a stale session user (an answer with a name is forwarded at once); an
    answer for another account, and a 409, reload the app in full, also with a quiz draft pending or an
    editor change unsaved (no "leave this page?" question), and when a quiz send fails between the clean-up
    and the reload (its draft does not come back), also when it fails with a 401 (the address survives); a late 401 from a save, after Log out and a new sign-in,
    leaves the new session alone, also when the new sign-in is the same account; a late 409 `other_account`
    from an older session does not reload; a late opening-read 401 after a new sign-in is dropped; Log out and
    a new sign-in while the photo is being prepared: no write is sent afterwards;
    with the logout request held pending (from the header and from the panel): only the loading state shows,
    no profile save proceeds, no sign-in form is reachable; after it settles (also on failure) the address is
    `/login`;
  - a quiz answer whose send comes back 401 during Log out, and one that comes back after a new sign-in: neither
    navigates nor clears the new session; a 401 goes to sign-in; `next` values `//x`,
    `/courses/..//courses`, `/courses/%`, `/login/`, `/welcome?next=...` fall back to the landing page;
    Continue saves the name, then the photo, then leaves; the
    "Skip photo" path; Log out;
  - choosing: the 25 MB and 60 MP refusals; the preview; the Avatar fallback;
  - each surface in section 6 shows the photo.
- Browser pass on the dev servers with a scratch account:
  - the step at 400px and on a laptop;
  - a large phone JPEG with a rotation flag, a transparent PNG;
  - one upload from Firefox (its canvas JPEG could not be probed here; the server accepts only a baseline one);
  - the header, the roster, the progress grid and the course page Teachers card;
  - the superuser removing a photo.
- Safari: the file picker, the rotation, and the encode.

## 11. Left to the builder

The exact markup and CSS of the step and the dialog, within the existing tokens; helper names; how the access
rule is written as one query; the frontend upload helper; splitting the work into tasks.
