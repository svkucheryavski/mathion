# Live preview — design

Status: rev 2, APPROVED by the owner 2026-11-28 ( rev 2 after the builder check: draft content, edited quizzes, links in page text, back buttons). Branch `feat/live-preview` from main.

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
- Course admins (and superusers) can already read any version's assets (`GET /assets/{id}/{filename}`,
  `GET /api/versions/{id}/assets`) in every state, except a disabled version (403). The preview uses these as
  they are.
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

### Server: one new module, one behaviour-free extraction

New file `backend/mathion/api/preview.py`, its own router, registered beside the others. All three endpoints:

- allow only a superuser or a `CourseAdmin` of the item's course (403 otherwise, with the same wording the
  content endpoint uses);
- accept an item in a version of any state (`created`, `published`, `archived`); a disabled version gives
  403 "This version is disabled";
- are read-only: no `db.add`, no commit, no `UserItemState`.

1. `GET /api/preview/versions/{version_id}/content` — the student content of the version, in exactly the
   shape of `GET /api/versions/{id}/content` (`VersionContent`), for any state, plus the version's `label` in a
   separate top-level field `preview_label` for the preview bar (the student content leaves the label out on
   purpose, `tests/test_versions.py:465-475`). So that "looks match by construction" holds, the code that builds
   the course/version/blocks tree inside `get_content_json` moves into a module-level helper in
   `api/content.py` (for example `build_version_content(db, version) -> dict`); `get_content_json` keeps its
   access and state checks and returns the helper's result. *My call:* this extraction is the one edit to
   existing code; it changes no behaviour, and the existing content tests pin that unchanged. Copying the tree
   code instead would reintroduce the drift approach B was rejected for.
2. `POST /api/preview/items/{item_id}/check` — body `QuizSubmitRequest` (unchanged schema). Validates the
   answers exactly as `submit_quiz` does (same refusals and wording for a non-quiz item, missing or extra
   answers), then marks each question with **`mathion.quiz.evaluate_question`**, loading the option ids the
   same way `submit_quiz` does. Returns `{item_id, score_correct, score_total}` (new schema
   `PreviewCheckResponse`). It knows nothing of attempts.
3. `GET /api/preview/items/{item_id}/reveal` — returns the item's questions with their correct answers and
   explanations: the `QuestionReveal` fields, with `student_answer` null (the tab fills it in). No attempt
   check on the server: an admin can read the answers in the editor anyway; the tab asks only after the last
   attempt, as the student page does.

`api/quiz.py` is not edited. A test pins that the preview check and the real submit give the same scores for
the same answers across every question type (single, multiple, numeric with precision, text), so the two can
never drift apart unnoticed.

### Browser: a preview tab that fills the student store from a different source

A browser tab has its own memory, so the preview tab can use the student course store
(`stores/currentCourse.svelte.ts`) without any effect on another tab.

- **Routes** (new, `auth: true`): `/preview/v/:versionId` (course page) and
  `/preview/v/:versionId/seq/:sequenceId` (sequence player). New wrapper pages `PreviewCourseView.svelte` and
  `PreviewSequencePlayer.svelte` render the existing `CourseView` / `SequencePlayer` inside a preview frame:
  the preview bar on top and a preview context (below).
- **Loading** (new `lib/preview/previewCourse.svelte.ts`): `loadPreview(versionId)` reads
  `/api/preview/versions/{id}/content` and fills `currentCourse.value` with that content, an empty state (or the saved
  one, below), `miniProjectsByBlockId = {}` and `teachers = []`. With those empty, the course page already
  shows no deadlines, no teachers card and no mini-project links: run-only parts disappear without new
  branches in the course components.
- **Saving in the tab**: the store's `state` (read marks, time, attempts, last answers, last scores) is written
  to `sessionStorage` under a key per version after each change, and read back by `loadPreview`. sessionStorage
  is per tab and is cleared when the tab closes, which is exactly the owner's rule A. On load, entries for
  items no longer in the content are dropped. Storage that throws or is empty (private window) just means a
  fresh preview.
- **A quiz edited after it was answered** (*my call*): question and option edits keep their ids, so a saved
  attempt could otherwise show an old score against a fixed answer key. On load, every quiz with saved last
  answers is checked again through `/api/preview/items/{id}/check` and its saved score replaced by the new one;
  attempts and answers stay. If that check refuses (questions added or removed, an option gone), the quiz's
  saved state is cleared and it starts fresh. The preview never shows a score the current key would not give.
- **Data-source seam**: the student components call the server in four places:
  `/api/courses/{slug}/my-version` + content + state (the store's `loadCourse`), `/api/items/{id}/track`
  (`lib/coverage.svelte.ts`), and `/api/items/{id}/submit` and `/reveal` (`QuizItem.svelte`). A small new module
  `lib/studentSource.ts` defines these calls with the **current code as the default**. The preview wrapper puts
  a preview source in Svelte context:
  - track → marks the item covered in the store and adds the time locally, no request;
  - submit → refuses past the attempt limit as the server does, otherwise calls `/api/preview/items/{id}/check`,
    adds one to the tab's attempt count and returns a `QuizSubmitResponse` built from it (`can_retry` as the
    server computes it);
  - reveal → calls `/api/preview/items/{id}/reveal` and fills in the tab's last answers and scores.

  Outside a preview no context is set, the default runs, and the student pages behave exactly as today.
- **Links**: the student pages build `/courses/{slug}/…` addresses in a few places (`SequenceLink`, the sequence
  player's own navigation, "Back to course"). They take a base path from the same context, defaulting to
  `/courses/{slug}`; in the preview it is `/preview/v/{versionId}`, so moving around never leaves the preview.
  Links written inside page text go through `lib/linkRouter.ts`, which passes the authored address on
  unchanged. *My call:* the preview wrapper adds its own click handler (capture phase, preview tab only, the
  shared link router untouched) that rewrites a link to this course's page or one of its sequences
  (`/courses/{slug}` and `/courses/{slug}/seq/{id}…`, keeping `#item=`) to the matching preview address. Any
  other in-app link (another course, a mini-project) navigates as it does today and so leaves the preview;
  that is acceptable for a rare authored link.
- **Back buttons** (*my call*): the course page's "Back to courses" (header and error state, `CourseView.svelte`
  around lines 94-100) is not shown in the preview, through the same context (default: shown, as today). The
  sequence player's "Back to course" uses the base path, so it returns to the preview course page.
- **Preview bar**: a thin bar over the page: "Preview of <course> · <version label> — nothing is saved",
  a **Start over** button (clears the saved state and reloads the preview at the course page) and the hint
  "Close this tab to end the preview." The app's main navigation is not shown in the preview tab, so the author
  does not wander into the real app there.
- **Errors**: a disabled version shows "This version is disabled — enable it to preview it."; a 403 or 404
  shows "This preview is not available. Close this tab." (no button into the app).

### The link in the editor

`VersionEditPage` gets a **Live preview** link (with a new-tab symbol in front, `target="_blank"`,
`rel="noopener"`) in its header, for the version open in the editor. It is hidden while the version is
disabled (the item editor already says preview is unavailable then).

## What is left to the builder

- The exact place and look of the link and the preview bar, within the visual-refresh tokens.
- How the seam reaches the components (context helper names), as long as the default path is today's code.
- Whether `PreviewCheckResponse` reuses an existing schema shape.
- The sessionStorage key name and the write timing (after each change is fine).
- How the app's header and footer are hidden on the preview routes (`App.svelte` already hides them for
  `/login`, `/superuser` and the sequence player).

## Tests the design expects

- Server: all three endpoints refuse a non-admin, a student enrolled in a run of that version, and a disabled
  version; they work for created, published and archived versions; they write no rows (row counts before and
  after); check == submit for every question type; reveal returns the correct answers; the preview content of a
  published version equals the student content plus `preview_label`; the existing content tests pass unchanged.
- Browser: the preview loads a draft with no runs; run-only parts never show; a quiz uses up its attempts and
  reveals; a reload keeps answers; a quiz whose key changed is re-marked on reload, and one whose questions changed starts
  fresh; a same-course link in page text stays in the preview; Start over clears everything; no request goes to `/track`, `/submit`, `/reveal`
  or `/my-version` in a preview; every existing student test passes unchanged.
