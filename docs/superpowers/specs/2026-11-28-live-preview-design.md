# Live preview — design

Status: rev 6 (2026-11-28; rev 6: sign-in bookkeeping is not preview data, owner after Codex on Task 1). Rev 2 was APPROVED by the owner; revs 3-5 settle four spec-review rounds (2 Opus + Fable; the last round 0 Critical / 0 Important from all three, its minors folded in) as my calls, marked *my call* below; the owner's decisions are unchanged.

## Intent

While a course is being written (a draft, not published, no runs), its author wants to see it the way a
student will: read the pages, watch the videos, use the apps, answer the quizzes and see how they are marked.
Nothing the author does there is saved: when the preview tab is closed, every answer and mark is gone.

## Goals

- A **Live preview** link in the course editor opens the version being edited, as a student sees it, in a new
  browser tab. The link carries a new-tab symbol in front of it (owner: the one allowed exception to the
  same-tab rule).
- The preview shows the course content only: the course page with its blocks and sequences, and the sequence
  player with pages, videos, interactive apps and quizzes.
- Quizzes behave exactly as for a student: the same marking, the same attempt limit, the same reveal after
  the last attempt, the same progress marks and bars.
- Nothing is written to the database. Answers, attempts, "read" marks and progress live only in that tab.
  Sign-in bookkeeping is not preview data: the session's last-active time, which every signed-in request
  records at most every five minutes, is kept as on any page (owner, rev 6).
- A reload keeps the author's place and answers; closing the tab clears them (owner chose this, option A).
- A **Start over** button in the preview bar clears all answers and marks at once.

## Non-goals

- Anything that belongs to a run, not to the course: mini-projects, deadlines, groups, submissions, teachers.
  None of them appears in the preview (owner).
- Live updating while the author edits: the preview shows the version as it was when the tab loaded; a reload
  shows the latest edits.
- Previews for teachers (they monitor runs and have no editor) or for students.
- Sharing a preview link with someone who is not a course admin.

## Anti-goals

- Anything that breaks or changes what works today. The owner's rule for this feature: **as isolated from the
  existing code as possible, while reusing it.** The student pages, the quiz endpoints and the editor behave
  exactly as before for everyone who never opens a preview; every existing test stays green unchanged.
- A preview that marks a quiz differently from the real course. A preview that says "correct" where a student
  would be marked wrong is worse than no preview.
- Any row written by the preview (no hidden runs, no throwaway students, no attempt records).

## Constraints

- Owner rules: no new dependencies (frontend or backend); Svelte 5; one-line code comments; Postgres only.
- 400px phone width matters for student screens only; the preview is used by authors on laptops, but since
  it reuses the student pages it inherits their phone layout anyway.
- Course admins (and superusers) can already fetch any version's asset files (`GET /assets/{id}/{filename}`,
  `api/assets.py:142-174`) in every state, except a disabled version (403). The interactive apps and pictures in
  the preview load this way, unchanged.
- The student content endpoint `GET /api/versions/{id}/content` refuses a version that is not published or
  archived, also for an admin (`api/content.py:28-29`, pinned by
  `tests/test_content.py::test_content_json_draft_version_returns_403`). It stays exactly as it is; drafts
  reach the preview through the preview's own content endpoint (below).
- The student quiz endpoints (`POST /api/items/{id}/submit`, `GET /api/items/{id}/reveal`) require an active
  enrolment and a published or archived version, and write `UserItemState`. They are **not** touched.

## Approaches

- **A. The real student pages in a preview mode; the server marks quiz answers without saving (chosen).**
  A preview route renders the same page and item components students get. The course comes from the content
  endpoint admins already use; progress lives in the tab. Quiz answers go to a new admin-only endpoint that
  calls the same marking function students get and writes nothing. Looks and marking match the real course
  by construction. Cost: two small endpoints and a data-source seam in a few student components.
- **B. The same pages, marking in the browser.** The preview would receive the correct answers and mark
  locally. Rejected: a second copy of the marking rules (numeric precision, text matching) that must always
  match the server's; a drift makes the preview lie.
- **C. A hidden temporary run with a throwaway student, removed afterwards.** Rejected: it writes rows (the
  owner's "nothing stored"), a browser gives no reliable "tab closed" moment for the clean-up, and the run
  could leak into run lists and dashboards.

The owner picked A, with the isolation rule above.

## The design

### Files this touches

New: `backend/mathion/api/preview.py`, `backend/tests/test_preview*.py`, `frontend/src/lib/preview/*`,
`frontend/src/pages/PreviewCourseView.svelte`, `frontend/src/pages/PreviewSequencePlayer.svelte`, their tests.

Edited (every edit keeps today's behaviour as the default and every existing test green unchanged):

- backend: `api/content.py` (tree building moved into a helper), `main.py` (register the router);
- frontend: `routes.ts`, `App.svelte` (hide header and footer on the preview routes), a new seam module (for
  example `lib/studentSource.ts`; **not** inside `stores/currentCourse.svelte.ts`, because tests replace that
  module's `loadCourse` with `vi.mock` and a call from inside the module would bypass the mock), `lib/coverage.svelte.ts` (its default post asks the seam),
  `pages/CourseView.svelte`, `pages/SequencePlayer.svelte`, `components/course/SequenceLink.svelte`,
  `components/items/QuizItem.svelte` (their server calls and addresses go through the seam),
  `pages/editor/VersionEditPage.svelte` (the link).

**The template rule** (*my call*, from the review): `frontend/scripts/visual-refresh-gate.sh` pins the markup of
the reused components (child props, element order, attributes) and the exact source line of CourseView's back
button. So the seam lives in `<script>` code only: no new props, no new elements, no new attributes in
SequencePlayer, QuizItem, PageItem, VideoItem, InteractiveAppItem, BlockGroup or SequenceLink. The one template
change is in CourseView: its two "Back to courses" controls are wrapped in `{#if}` (never `hidden`), with the
pinned `IconButton` line kept character for character. `createCoverageTracker(id)` keeps its one-argument call
in the components (a test pins it), and no component imports a new module at load time that a test's module
mock would lack.

### Server: one new module, one behaviour-free extraction

New file `backend/mathion/api/preview.py`, its own router, registered beside the others. All three endpoints:

- check access **first**: only a superuser or a `CourseAdmin` of the version's course; anyone else
  (a student, a run teacher, an admin of another course) gets 403 "Access denied"; no session gives 401. Then
  a disabled version gives 403 "This version is disabled" (*my call*: access before disabled, so a non-admin
  never learns a version is disabled; a test pins the order). The browser tells the two apart by these exact
  detail strings;
- accept a version in any state (`created`, `published`, `archived`);
- are read-only: no `db.add`, no commit, no `UserItemState` (the shared sign-in check's last-active update aside).

1. `GET /api/preview/versions/{version_id}/content` — the student content of the version, in exactly the
   shape of `GET /api/versions/{id}/content` (`VersionContent`), for any state, plus a top-level
   `preview_label`: the version's `label`, or "v. {id}" when the label is empty (the student content leaves the
   label out on purpose, `tests/test_versions.py:465-475`). So that "looks match by construction" holds, the
   code that builds the course/version/blocks tree inside `get_content_json` (`api/content.py:53-104`) moves
   into a module-level helper (for example `build_version_content(db, version) -> dict`); `get_content_json`
   keeps its own checks, in their order, and returns the helper's result. *My call:* copying the tree code
   instead would reintroduce the drift approach B was rejected for; the existing content tests pin that the
   extraction changes nothing.
2. `POST /api/preview/items/{item_id}/check` — body `QuizSubmitRequest` (unchanged schema). Refuses exactly as
   `submit_quiz` does, same status and same detail: not a quiz (409), a quiz with no questions (409), missing or
   extra answers (422), a malformed body (422). Then marks each question with **`mathion.quiz.evaluate_question`**,
   loading the option ids the same way `submit_quiz` does. Returns `{item_id, score_correct, score_total}` (new
   schema `PreviewCheckResponse`). It knows nothing of attempts. Note: like submit, it does not refuse an
   option id that no longer exists; `evaluate_question` scores it as a wrong or ignored pick.
3. `GET /api/preview/items/{item_id}/reveal` — the item's questions with their correct answers and explanations,
   field for field as `reveal_quiz` returns them, with `student_answer` null and no scores (the tab fills those
   in). No attempt check on the server: an admin can already read the answers in the editor
   (`GET /api/items/{id}/questions`); the tab asks only after the last attempt, as the student page does.

`api/quiz.py` is not edited.

### Browser: the preview tab

A browser tab has its own memory, and the preview always lives in a tab of its own, so the preview can use the
student course store (`stores/currentCourse.svelte.ts`) without any effect on another tab or on students.

**Routes and the preview frame.** New routes (`auth: true`): `/preview/v/:versionId` (course page) and
`/preview/v/:versionId/seq/:sequenceId` (sequence player). The wrapper pages `PreviewCourseView` and
`PreviewSequencePlayer` show the preview bar and, below it, the existing `CourseView` / `SequencePlayer`.
`App.svelte` hides the app's header and footer on both preview routes (the footer is already hidden for the
sequence player by component name; the preview player needs the same).

**The seam** (*my call*, replacing rev 2's Svelte context, which cannot be read where the tracker is created,
inside `$effect` and promise callbacks): a small module of its own holds the tab's student source. By default it
is today's code, unchanged; its default load calls the store module's exported `loadCourse`. The reused code
asks this module for the items below. The preview source is registered only in a preview document (next).

**The preview has a page of its own** (*my call*, rev 5). The preview never runs inside a page that has shown,
or will show, real student pages:
- the preview module records, when the app starts, whether this page started on a preview route (the pages are
  imported when the app starts, so the module sees the first address before the router starts). Such a page is
  a **preview document**. The module has a small test seam to set this flag, because tests start at `/`;
- in any other page, the preview wrapper never runs the cold load and registers nothing. (A preview address
  pasted into page text is a known route, so the shared link router opens it in place.) It puts the previous
  address back with `history.replaceState` and starts a real new navigation to the preview address
  (`location.assign`), so history and Back behave exactly as for any full-page link today. That page is left
  the normal way: its memory goes with it, the browser asks first if a quiz answer is unsent (as today), and its
  requests and server state are untouched. If the reader cancels that prompt, the wrapper shows only an "Open
  the preview" button that starts the same navigation;
- in a preview document, the preview source and the preview's link handlers are registered **once**, after the
  first successful cold load, **for the whole page, and never removed**; a later cold load (after signing in
  again) only refills the store. Every reading-time post, check reply or late flush in that page goes to the
  preview source, whatever the route is at that moment, so nothing ever reaches the student endpoints, even
  while a page is being torn down;
- a preview document leaves the preview routes only by a **full page load**, with one exception: the sign-in
  page (after an expired session, or when the preview page starts signed out; the app moves there and back
  without a page load, no student page is shown on the way, and the cold load runs again on return). For any
  other non-preview route, `App.svelte`, where the matched route's page is chosen, renders **no page component**
  in a preview document and starts a full page load of that address at once, so no real page mounts or sends a
  request first (the router itself is untouched). If the reader cancels the leave-page prompt, that empty frame
  shows only a link to the address. There is no clean-up step, because the page it would clean up is gone;
- unsent quiz answers therefore behave as for a student: they survive the sign-in round trip (the app decides at
  sign-in, as today) and are kept while moving around inside the preview.

- **load(slug)** — `CourseView` calls `loadCourse` on every mount and `SequencePlayer` when the slug differs.
  In the preview, load resolves at once with the snapshot already in the store; it never fetches again;
- **track(itemId, payload)** — the default posts `/api/items/{id}/track`. The preview mirrors `track_item`
  (`api/student.py`): it adds the time, sets `last_visited_at`, and marks the item covered **only** when the
  payload carries `is_covered: true` (reading time alone never covers, as for a student; the components also call
  `markItemCovered` themselves when a page is read, a video marked watched or an app ready). The choice happens
  inside `coverage.svelte.ts`'s default post, so the components' calls stay as they are;
- **submit(itemId, answers)** — the limit counts the attempts recorded **plus sends still in flight** for that
  quiz; past it the preview throws `new ApiError(409, 'Max attempts reached')`, exactly `MAX_ATTEMPTS_DETAIL`,
  which QuizItem matches on (its `e.detail === 'Max attempts reached'` test). Otherwise it calls the check endpoint and, when the reply arrives,
  records the attempt in the store itself (the count **at that moment** + 1, the answers sent, the score), as the
  server would even if the quiz is no longer on screen, and returns a `QuizSubmitResponse` built from that
  (`can_retry` as the server computes it). QuizItem's own `recordQuizAttempt` then writes the same values again,
  harmlessly. A reply that belongs to an older preview generation (see Start over) is dropped;
- **reveal(itemId)** — calls the reveal endpoint and returns a complete `QuizRevealResponse`: `item_id`,
  `attempt_count` from the tab, `score_correct`/`score_total` from the tab's last score, and each question's
  `student_answer` from the tab's last answers;
- **errors the preview turns into sentences** — the source never shows a toast itself; it throws an `ApiError`
  whose message is the sentence, and QuizItem shows it as it shows any error. The "changed" error never carries
  the detail `Max attempts reached`;
- **base path** — the student pages build `/courses/{slug}/…` addresses: `SequenceLink`, `SequencePlayer`'s
  eight sites (its replace-navigations to `#item=`, Next/Previous across sequences, Finish, the crumb, "Back to
  course" twice) and CourseView's links. All ask the seam; the default is `/courses/{slug}`, the preview's is
  `/preview/v/{versionId}`. A missed site would leave the preview, so the browser tests check every one;
- **back buttons** — whether CourseView shows "Back to courses" (default yes; preview no).

**The snapshot.** The preview fills the store with the content, the tab's state, `miniProjectsByBlockId = {}`,
`teachers = []`, `course.id = 0` (no student page reads it) and the slug **`preview:{versionId}`** (*my call*).
Real slugs match `^[a-z0-9]+(?:-[a-z0-9]+)*$`, so no real page can ever take the preview snapshot for its own
course (the real `SequencePlayer` and `MiniProjectDetailPage` trust a snapshot whose slug matches). With the
mini-project map and teachers empty, the course page already shows no deadlines, no teachers card and no
mini-project links.

**Cold load** (the only time the preview fetches the course; *my call*). Whenever a preview route is shown and
the store does not hold the `preview:{versionId}` snapshot loaded for the signed-in user (a new tab, a reload,
the return after an expired sign-in, where the app clears the store and comes back without a page load, or a
different admin signing in), the wrapper, before showing any page:
1. fetches `/api/preview/versions/{id}/content`;
2. reads the saved state from `sessionStorage` (key per version **and signed-in user**, so another admin signing
   in to the same tab never sees the first one's answers); storage that is empty or throws means a fresh start;
3. drops saved entries for items no longer in the content;
4. for each quiz with saved answers: if any saved option id is no longer among **that question's** options in
   the content, its saved state is cleared (the server would not refuse it, see check above); otherwise the saved
   answers are checked again and the saved score replaced. A 409 or 422 clears that quiz's saved state; a 403
   or 404 shows the whole-preview error; any other failure (network, 5xx) shows "The preview could not load.
   Try again." with a **Try again** button, so a score that was not checked is never shown;
5. only then fills the store, registers the preview source, starts saving, and mounts the page. Moving between
   the course page and the sequence player is in-app navigation and reuses the snapshot.

**Saving in the tab.** After each change, the store's `state` is written to `sessionStorage` under that key. It
is written only while the preview snapshot (`preview:{versionId}`) is in the store, and only after the cold
load has finished. sessionStorage is per tab and ends with the tab, which is the owner's rule A. (Browsers
bring it back when a closed tab is reopened with Cmd+Shift+T, and copy it when a tab is duplicated; both are
acceptable.)

**An open preview tab while the author edits** (the usual loop). The page keeps showing the content it loaded;
the bar says to reload for the latest edits. If a quiz was changed meanwhile, the check or reveal may disagree
with the page: the preview source turns a 409 or 422 into the error "This quiz changed since the preview
loaded. Reload this tab.", and a 403 or 404 into "This preview is no longer available. Reload this tab." A
reveal whose questions differ from the quiz on screen, or whose correct options include one the page does not
show, gives the same "changed" error instead of an answer key the page cannot draw. (A numeric or text key
changed mid-session shows the new key next to a score marked under the old one; the reload hint covers it, and
a reload re-marks.)

**Leaving the preview** (*my call*). The preview's own click handler (capture phase, registered in the preview
tab only; the shared `linkRouter` untouched) handles links in page text:
- a link to this course's page or one of its sequences (`/courses/{slug}`, `/courses/{slug}/seq/{id}…`, keeping
  `#item=`) is rewritten to the preview address. The handler also rewrites the link's `href` on
  `pointerdown` and `focusin`, so a ⌘-click, a middle-click or the status bar get the preview address too;
- any other in-app link (another course, a mini-project) is opened with a **full page load** (see "The preview
  has a page of its own"), so the preview page's memory (store, unsent quiz answers, the registered source) is
  gone before a real page runs.

With an unsent quiz answer, closing the tab or following such a link raises the browser's leave-page prompt, as
it does for a student (`quizDrafts.svelte.ts`); that is intended.

**Preview bar.** A thin bar over the page: "Preview of <course> · <preview_label> — nothing is saved", the hint
"Reload this tab to see your latest saved edits. Close it to end the preview.", and a **Start over** button.
Start over first stops saving and starts a new preview generation (so a check reply or reading-time post that
lands afterwards is dropped and cannot write anything back), then clears unsent quiz answers (`clearAllDrafts`,
which also stops the browser's leave-page prompt), empties the state, removes the saved key and does a full page
load of the preview course page.

**Errors in the frame.** The wrapper owns the cold load, so its errors never show the student wording:
"This version is disabled" → "This version is disabled — enable it to preview it."; "Access denied", any other
403, a 404, or a malformed address (`/preview/v/abc`) → "This preview is not available. Close this tab." Neither
offers a button into the app. (A student who follows a preview address pasted into a page gets the same
"not available" sentence: the server refuses before anything is shown.) A sequence that no longer exists shows the player's own "Sequence not found",
whose "Back to course" uses the preview base path.

**What students would see differently** (noted, not designed away). The preview shows the HTML as last saved;
publishing re-renders it and refuses unfinished quizzes (`api/versions.py:281-376`). So a draft question with no
correct answer marks every answer wrong in the preview, and an empty draft shows CourseView's "This course has
no published blocks yet." Both are what the draft really holds.

### The link in the editor

`VersionEditPage` gets a **Live preview** link with a new-tab symbol in front, drawn as an inline SVG icon (the
gate's emoji scan refuses arrow characters such as ↗ in that file) (`target="_blank"`,
`rel="noopener"`, so the new tab starts with empty storage) in its header. It opens the version's course page,
or the sequence open in the editor when there is one (`/preview/v/{vid}/seq/{sid}`). It is hidden while the
version is disabled. Item, quiz and settings edits happen in modal dialogs that cover the page, so the link
cannot be clicked with one half-typed; a block or sequence title typed inline and not yet saved is simply not in
the preview.

## What is left to the builder

- The exact place and look of the link and the preview bar, within the visual-refresh tokens.
- The seam module's name and shape, as long as the default path is today's code and the template rule holds.
- Whether `PreviewCheckResponse` reuses an existing schema shape; the sessionStorage key format.

## Manual browser pass (Chrome by me, Safari by the owner)

- Follow a preview address pasted into a page in an ordinary tab, then press Back: the real page is live (not a
  stale copy) and behaves as today.
- An expired session in the middle of a preview: sign in again, the preview returns with its answers.
- Start over, the new-tab symbol, the preview bar at laptop and phone widths.

## Tests the design expects

- Server:
  - access: a course admin and a superuser pass; a student enrolled in a run of that version, a run teacher of
    that version, an admin of a **different** course using this course's ids, and no session are refused;
    access is checked before "disabled";
  - all three work for created, published and archived versions and write no rows (row counts before/after);
  - check == submit for every question type, including wrong and partial multiple-choice picks, duplicate picks,
    a non-numeric answer to a numeric question and a stale option id; every submit refusal (not a quiz, no
    questions, missing answers, extra answers, malformed body) gives the same status and detail from check;
  - reveal equals `reveal_quiz` field by field on a used-up quiz, apart from `student_answer` and the scores;
  - the preview content of a published version equals the student content plus `preview_label`; an empty label
    gives "v. {id}"; the existing content tests pass unchanged.
- Browser:
  - a draft with no runs loads; run-only parts never show;
  - **no student requests**: in a preview session nothing goes to `/my-version`, `/my-teachers`, the mini-project
    lists, `/api/versions/*/content`, `/api/versions/*/state`, `/track`, `/submit` or `/reveal`;
  - a quiz uses up its attempts (the 409 is an `ApiError` with detail `Max attempts reached`) and reveals with
    the right attempt count and score;
  - reading time never marks an item covered by itself; Mark watched and a read page do;
  - a reload keeps answers; a deep reload of `/preview/v/N/seq/M#item=K` lands on the same item; a 401
    mid-preview, then signing in again, brings the preview back with its answers;
  - a preview address followed inside an ordinary tab runs no cold load and registers nothing there; it starts a
    real navigation to the preview address (history as for any full-page link); a cancelled prompt leaves only
    an "Open the preview" button;
  - in a preview page, moving to any non-preview route other than the sign-in page mounts no page component and
    starts a full page load; a page torn down on the way out sends no `/track` request; unsent answers survive
    the sign-in round trip; a second cold load after signing in again registers nothing twice;
  - a submit still in flight counts toward the limit (leave, return, submit again: no extra attempt); Start
    over with a submit in flight leaves nothing behind;
  - a revealed key with an option the page does not show gives the "changed" error, shown once;
  - on reload a quiz with a changed key is re-marked, one with a removed question or option starts fresh, and a
    network failure during the re-check offers Try again without showing a score;
  - an open tab whose quiz changed shows the "changed" toast, not the server's raw text;
  - every base-path site (the eight in SequencePlayer, SequenceLink, CourseView) stays inside the preview;
  - a same-course link in page text stays in the preview, also via ⌘-click; another in-app link leaves with a
    full page load and the store does not travel;
  - Start over clears everything without a leave-page prompt;
  - a draft sequence with no items and a draft quiz with no questions render; sessionStorage that throws is
    survived;
  - every existing test and the visual-refresh gate pass unchanged.
