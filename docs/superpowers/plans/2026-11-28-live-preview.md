# Live Preview Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A "Live preview" link in the course editor opens a version, drafts included, as a student sees it in a page of its own; quizzes are marked by the real marking code and nothing is written to the database.

**Architecture:** A new read-only server module (`api/preview.py`) serves the student content of any version and marks/reveals quiz answers with `evaluate_question`, writing nothing. In the browser, a small seam module (`lib/studentSource.ts`, default = today's code) carries the student pages' four server calls and their addresses; a preview document registers a preview source once, after a cold load that re-marks saved answers, and keeps its state in `sessionStorage`.

**Tech Stack:** FastAPI, SQLAlchemy 2, PostgreSQL 17, pytest (`backend/.venv`); Svelte 5 runes, vitest (`npm test`), `npm run check`, `zsh scripts/visual-refresh-gate.sh`.

**Spec:** `docs/superpowers/specs/2026-11-28-live-preview-design.md` (rev 5, commit ceb0ab3b). Read it before every task; it is the binding authority.

## Global Constraints

- Owner's isolation rule: nothing that works today changes for anyone who never opens a preview; **every existing test and the visual-refresh gate pass unchanged** (new tests and new gate lines may be added; existing ones are never edited).
- No new dependencies (backend or frontend). Svelte 5 runes only. Code comments: one short plain line.
- Python only through `backend/.venv` (`backend/.venv/bin/pytest`). Never two test processes at once.
- `api/quiz.py`, `lib/linkRouter.ts`, `lib/router.svelte.ts` and `stores/currentCourse.svelte.ts` are not edited.
- Template rule: no new props, elements or attributes in SequencePlayer, QuizItem, PageItem, VideoItem, InteractiveAppItem, BlockGroup or SequenceLink; the only template change in a reused student page is CourseView's two "Back to courses" controls wrapped in `{#if}` with the pinned `IconButton` line unchanged character for character.
- Exact strings: 403 "Access denied"; 403 "This version is disabled"; 409 `Max attempts reached`; "This quiz changed since the preview loaded. Reload this tab."; "This preview is no longer available. Reload this tab."; "This version is disabled — enable it to preview it."; "This preview is not available. Close this tab."; "The preview could not load. Try again."; bar: "Preview of <course> · <label> — nothing is saved" and "Reload this tab to see your latest saved edits. Close it to end the preview."; empty label → "v. {id}".
- Preview snapshot slug: `preview:{versionId}`. Storage key: per signed-in user id and version id.
- Branch `feat/live-preview`. Per task: Opus + Fable review of the uncommitted diff until both are clean, then the owner's OK, then commit (trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`). Never push.

## Review Focus

1. A quiz edited in the editor while its preview tab is open (question added, option deleted, key changed): the author gets the "changed" sentence, never the server's raw `Missing answers…` text or an answer key for options the page does not show. → Task 4 tests `previewSource.reveal refuses a key the page cannot draw`, `submit maps 422 to the changed sentence`.
2. An expired session mid-preview: sign-in and return without a page load must cold-load again (no blank page) and keep the answers. → Task 5 test `the frame cold-loads again when the store was cleared by a 401`.
3. A preview address pasted into page text and followed in an ordinary tab: no cold load, nothing registered, a real navigation. → Task 5 test `in an ordinary document the frame registers nothing and replaces the location`.
4. A page torn down on the way out of a preview document: its reading-time flush must go to the preview source, never `/track`. → Task 5 test `leaving the preview sends no student request`.
5. A submit still in flight when the author leaves and returns: no extra attempt. → Task 4 test `submit counts sends still in flight toward the limit`.

---

### Task 1: Server — the content helper and the preview content endpoint

**Files:**
- Modify: `backend/mathion/api/content.py:13-106` (move the tree building into a helper; behaviour unchanged)
- Create: `backend/mathion/api/preview.py`
- Modify: `backend/mathion/main.py` (import + `app.include_router(preview_router)` beside the others, before the SPA fallback)
- Modify: `backend/mathion/schemas.py` (no new schema needed here; the endpoint returns a dict)
- Test: `backend/tests/test_preview_content.py`

**Interfaces:**
- Produces: `build_version_content(db: Session, version: CourseVersion) -> dict` in `api/content.py` (version with `course` loaded; returns exactly today's `{"course", "version", "blocks"}` dict).
- Produces in `api/preview.py`: `router`; `preview_version(db: Session, user: User, version_id: int) -> CourseVersion` (404 "Version not found" if missing; then 403 "Access denied" unless `user.is_superuser` or a `CourseAdmin` of `version.course_id`; then 403 "This version is disabled"); `GET /api/preview/versions/{version_id}/content` returning `build_version_content(...)` plus `"preview_label": version.label or f"v. {version.id}"`.

- [ ] **Step 1: Write the failing tests** in `backend/tests/test_preview_content.py`. Build a course with a draft version (block → sequence → page item and quiz item with a single-choice question), as `tests/test_quiz_api.py::_setup_quiz` does, but without publishing. Make a non-superuser course admin (`User` + `CourseAdmin` row, logged in with `student_client_for`). Tests:
  - `test_course_admin_gets_draft_content`: 200; `body["version"]["state"] == "created"`; `body["preview_label"] == "L"`; the quiz item's questions carry no `is_correct`/`correct_*` keys.
  - `test_superuser_gets_draft_content` (`admin_client`): 200.
  - `test_published_preview_equals_student_content`: publish, then the preview body minus `preview_label` equals `GET /api/versions/{id}/content` for the same admin.
  - `test_empty_label_reads_v_id`: label `""` → `preview_label == f"v. {vid}"`.
  - `test_refused_for_everyone_else`: a student enrolled in a run of that version, a run teacher (`RunTeacher`) of that version, an admin of a different course → 403 "Access denied"; no session (`client`) → 401.
  - `test_access_is_checked_before_disabled`: disable the version; a non-admin gets "Access denied", the course admin gets "This version is disabled".
  - `test_unknown_version_404`.
  - `test_writes_no_rows`: counts of `UserItemState`, `StudentEnrollment`, `Run` before == after.
- [ ] **Step 2: Run** `cd backend && .venv/bin/pytest tests/test_preview_content.py -q` — Expected: FAIL (404 for every preview call).
- [ ] **Step 3: Implement** `build_version_content` (cut lines 53-104 of `get_content_json` into it; `get_content_json` keeps its checks in their order and returns the helper's result) and `api/preview.py` as in Interfaces; load the version with `joinedload(CourseVersion.course)` as `get_content_json` does.
- [ ] **Step 4: Run** `.venv/bin/pytest tests/test_preview_content.py tests/test_content.py tests/test_versions.py -q` — Expected: all pass (existing content tests unchanged).
- [ ] **Step 5: Run the full backend suite** `.venv/bin/pytest -q > ../.superpowers/sdd/2026-11-28-live-preview/t1-backend.txt 2>&1; tail -1` — Expected: all pass.
- [ ] **Step 6: Review loop and commit** (`feat(preview): read-only preview content endpoint for any version state`).

### Task 2: Server — check and reveal without saving

**Files:**
- Modify: `backend/mathion/api/preview.py`
- Modify: `backend/mathion/schemas.py` (add `PreviewCheckResponse`, `PreviewRevealResponse`)
- Test: `backend/tests/test_preview_quiz.py`

**Interfaces:**
- Consumes: `preview_version` (Task 1).
- Produces: `PreviewCheckResponse(item_id: int, score_correct: int, score_total: int)`; `PreviewRevealResponse(item_id: int, questions: list[QuestionReveal])`; `POST /api/preview/items/{item_id}/check` (body `QuizSubmitRequest`) → `PreviewCheckResponse`; `GET /api/preview/items/{item_id}/reveal` → `PreviewRevealResponse` with `student_answer=None` on every question. Item lookup: `get_or_404` on Item, Sequence, Block as `_check_quiz_access` does, then `preview_version(db, user, block.version_id)`.
- Refusals copied from `submit_quiz`, same status and detail: not a quiz → 409 "Can only submit answers to quiz items"; no questions → 409 "Quiz has no questions"; answer ids ≠ question ids → 422 `f"Missing answers for questions: {missing}"`. Reveal on a non-quiz → 409 "Not a quiz item".

- [ ] **Step 1: Write the failing tests** in `backend/tests/test_preview_quiz.py`, reusing a published quiz where parity with the student endpoints is compared (an enrolled student submits through `/api/items/{id}/submit`, the course admin checks the same answers through `/api/preview/items/{id}/check`):
  - `test_check_equals_submit` (parametrised): single choice right/wrong; multiple choice all right, partial, one right one wrong, all picked, duplicate picks; numeric within and outside precision and a non-numeric string; text answer right and wrong; a stale option id (an option deleted after the student's attempt is impossible on a published version, so compare against `mathion.quiz.evaluate_question` directly for that case). Assert `score_correct`/`score_total` equal.
  - `test_check_refusals_match_submit`: not a quiz, a quiz with no questions, missing answer, extra answer, malformed body (`{"answers": 5}`) → same status and detail from both endpoints (the student side on a published copy; the preview side on a draft).
  - `test_check_works_on_draft_and_archived`; `test_check_writes_no_rows` (UserItemState count unchanged, also after 10 checks).
  - `test_reveal_matches_reveal_quiz`: after the student uses up attempts, every `QuestionReveal` field except `student_answer` equals the student reveal; preview `student_answer` is null.
  - `test_reveal_needs_no_attempts`: a course admin gets the reveal of a draft quiz never answered.
  - `test_quiz_endpoints_refuse_everyone_else`: as Task 1's list, for both endpoints; access before disabled.
- [ ] **Step 2: Run** `.venv/bin/pytest tests/test_preview_quiz.py -q` — Expected: FAIL (404).
- [ ] **Step 3: Implement** both endpoints: load questions ordered `Question.order, Question.id`; for choice questions load option ids and correct ids as `submit_quiz` does and call `evaluate_question(q_type=..., student_answer=..., correct_option_ids=..., all_option_ids=..., correct_numeric=..., precision=..., correct_text=...)`. No `db.add`, no commit.
- [ ] **Step 4: Run** `.venv/bin/pytest tests/test_preview_quiz.py tests/test_quiz_api.py -q` — Expected: PASS.
- [ ] **Step 5: Full backend suite** to `t2-backend.txt` — Expected: all pass.
- [ ] **Step 6: Review loop and commit** (`feat(preview): mark and reveal quiz answers without saving`).

### Task 3: Browser — the student seam (no behaviour change)

**Files:**
- Create: `frontend/src/lib/studentSource.ts`
- Modify: `frontend/src/lib/coverage.svelte.ts` (`defaultPostTrack` asks the seam)
- Modify: `frontend/src/pages/CourseView.svelte` (load via seam; back controls in `{#if}`)
- Modify: `frontend/src/pages/SequencePlayer.svelte` (load and its eight `/courses/${courseSlug}` sites via seam, script only)
- Modify: `frontend/src/components/course/SequenceLink.svelte` (href via seam, script only)
- Modify: `frontend/src/components/items/QuizItem.svelte` (submit and reveal via seam, script only)
- Test: `frontend/src/tests/studentSource.test.ts`

**Interfaces:**
- Produces in `lib/studentSource.ts`:
  ```ts
  export type StudentSource = {
    load(slug: string): Promise<void>;
    track: PostTrack;                       // from lib/coverage.svelte
    submit(itemId: number, answers: Record<string, number[] | string>): Promise<QuizSubmitResponse>;
    reveal(itemId: number): Promise<QuizRevealResponse>;
    courseBase(slug: string): string;       // default `/courses/${slug}`
    showBackToCourses: boolean;             // default true
  };
  export const defaultSource: StudentSource;
  export function studentSource(): StudentSource;          // registered or default
  export function registerStudentSource(s: StudentSource): void; // throws if one is already registered
  export function __resetStudentSourceForTests(): void;
  ```
- Defaults are today's calls with today's arguments: `loadCourse(slug)` imported statically from `../stores/currentCourse.svelte` (called synchronously, so tests that assert `vi.mocked(loadCourse)` still pass); `api.post(\`/api/items/${id}/track\`, payload)` via the same dynamic `import('./api')` coverage uses today; `api.post<QuizSubmitResponse>(\`/api/items/${id}/submit\`, { answers })`; `api.get<QuizRevealResponse>(\`/api/items/${id}/reveal\`)`.

- [ ] **Step 1: Write the failing tests** in `studentSource.test.ts`: `defaults call today's endpoints with today's arguments` (mock `../lib/api` and the store module; assert exact call args for each of load/track/submit/reveal; `courseBase('algebra') === '/courses/algebra'`; `showBackToCourses === true`); `a registered source answers instead`; `registering twice throws`.
- [ ] **Step 2: Run** `cd frontend && npm test -- src/tests/studentSource.test.ts` — Expected: FAIL (module missing).
- [ ] **Step 3: Implement** the module, then route the call sites through `studentSource()`: CourseView and SequencePlayer `loadCourse(courseSlug)` → `studentSource().load(courseSlug)`; every `/courses/${courseSlug}` in SequencePlayer's script (and its template `href`/`onclick` expressions, which are attribute *values*, not new attributes) → `${studentSource().courseBase(courseSlug)}`; SequenceLink's `href` derived likewise; QuizItem's `api.post(...submit...)`/`api.get(...reveal...)` → `studentSource().submit(id, sent)` / `.reveal(item.id)`; coverage `defaultPostTrack` → `(id, p) => studentSource().track(id, p)`; CourseView wraps its header `IconButton` line and its error-state Button in `{#if studentSource().showBackToCourses}`.
- [ ] **Step 4: Run** the whole frontend suite `npm test > ../.superpowers/sdd/2026-11-28-live-preview/t3-fe.txt 2>&1` (green = exit 0 and no "Errors"/"Unhandled" line), `npm run check` (0 errors), `zsh scripts/visual-refresh-gate.sh` (ALL PASS) — Expected: every existing test and the gate pass with no test or gate line edited. If a gate line fails, change the code, never the gate.
- [ ] **Step 5: Review loop and commit** (`refactor(student): route the student pages' server calls and addresses through one seam`).

### Task 4: Browser — preview state, source and cold load

**Files:**
- Create: `frontend/src/lib/preview/previewDocument.ts`, `frontend/src/lib/preview/previewState.svelte.ts`, `frontend/src/lib/preview/previewSource.ts`, `frontend/src/lib/preview/coldLoad.ts`
- Modify: `frontend/src/lib/types.ts` (add `PreviewContent`, `PreviewCheckResponse`)
- Test: `frontend/src/tests/previewSource.test.ts`, `frontend/src/tests/previewColdLoad.test.ts`, `frontend/src/tests/previewState.test.ts`

**Interfaces:**
- Consumes: `StudentSource` (Task 3); `/api/preview/versions/{id}/content`, `/api/preview/items/{id}/check`, `/api/preview/items/{id}/reveal` (Tasks 1-2); `currentCourse` (assigned directly), `clearAllDrafts`.
- Produces:
  - `previewDocument.ts`: `isPreviewPath(path: string): boolean` (matches `/preview/v/<anything>` and `/preview/v/<anything>/seq/<anything>`); `isPreviewDocument(): boolean` (captured from `location.pathname` when the module is first evaluated); `__setPreviewDocumentForTests(v: boolean): void`.
  - `previewState.svelte.ts`: `previewKey(userId: number, versionId: number): string` (`mathion.preview.${userId}.${versionId}`); `readSaved(key: string): Record<string, ItemStateEntry> | null` (null on empty, bad JSON or a throwing storage); `startSaving(key: string, versionId: number): void` (an `$effect.root` writing `JSON.stringify(state.items)` whenever it changes, only while `currentCourse.value?.slug === \`preview:${versionId}\`` and saving is on; a throwing storage is ignored); `stopSaving(): void`; `generation(): number`; `startOver(key: string, versionId: number): void` (stopSaving → bump generation → `clearAllDrafts()` → empty `state.items` → `sessionStorage.removeItem(key)` → `location.assign(\`/preview/v/${versionId}\`)`); `previewMeta` (`$state<{ versionId: number; userId: number; label: string } | null>`).
  - `previewSource.ts`: `PREVIEW_CHANGED`, `PREVIEW_GONE` (the exact sentences); `createPreviewSource(versionId: number): StudentSource` with:
    - `load` resolves at once;
    - `track(itemId, p)`: does nothing unless the store holds `preview:{versionId}`; otherwise creates the entry if absent (the shape `recordQuizAttempt` creates), adds `p.time_spent`, sets `last_visited_at = new Date().toISOString()`, sets `is_covered = true` only when `p.is_covered === true`;
    - `submit`: if recorded attempts + in-flight sends for the item ≥ `version.max_quiz_attempts`, throw `new ApiError(409, 'Max attempts reached')`; else POST check, and when it returns, if the generation is unchanged and the snapshot is still loaded, write attempt = current count + 1, `last_answers`, `last_score` into the entry and return `{ item_id, attempt_count, max_attempts, score_correct, score_total, can_retry: attempt_count < max_attempts }`; errors: 409/422 → `new ApiError(409, PREVIEW_CHANGED)`, 403/404 → `new ApiError(403, PREVIEW_GONE)`, others rethrown;
    - `reveal`: GET reveal; throw `ApiError(409, PREVIEW_CHANGED)` if its question ids differ from the quiz's questions in the store or any `correct_option_ids` entry is not among that question's options in the store; else return `QuizRevealResponse` with `attempt_count` and the score from the entry and each `student_answer` from `last_answers`; same error mapping;
    - `courseBase()` returns `/preview/v/${versionId}`; `showBackToCourses: false`. The source never calls `pushToast`.
  - `coldLoad.ts`: `type ColdLoad = { ok: true } | { ok: false; kind: 'disabled' | 'unavailable' | 'retry' }`; `coldLoad(versionId: number, userId: number): Promise<ColdLoad>`: fetch content (403 "This version is disabled" → `disabled`; other 403, 404, 422 → `unavailable`; anything else → `retry`); read the saved items; drop items not in the content; for each saved quiz with `last_answers`, clear it if any saved option id is not among **that question's** options, else re-check it (409/422 clears it; 403/404 → `unavailable`; other failure → `retry`) and replace `last_score`; then assign `currentCourse.value = { slug: \`preview:${versionId}\`, versionId, course: { id: 0, slug: content.course.slug, name: content.course.name }, version: content.version, blocks: content.blocks, state: { version_id: versionId, items }, miniProjectsByBlockId: {}, teachers: [] }` and set `previewMeta`. Nothing is assigned before every check has settled.

- [ ] **Step 1: Write the failing tests** (mock `../lib/api`; a fake `sessionStorage` per test, one that throws in some):
  - `previewSource.test.ts`: `track never covers by time alone`; `track covers on is_covered true`; `track does nothing without the snapshot`; `submit builds the response and records the attempt`; `submit refuses past the limit with ApiError 409 'Max attempts reached'`; `submit counts sends still in flight toward the limit` (two sends with one attempt left: the second throws 409); `submit maps 422 to the changed sentence` (status 409, `displayMessage === PREVIEW_CHANGED`, detail ≠ 'Max attempts reached'); `submit maps 404 to the gone sentence`; `a reply after Start over's generation bump writes nothing`; `reveal fills attempt count, score and student answers`; `reveal refuses a key the page cannot draw` (extra question id; correct option id not on screen); `courseBase and showBackToCourses`.
  - `previewColdLoad.test.ts`: `fills the snapshot with preview slug, empty run parts, course id 0`; `drops saved items no longer in the content`; `re-marks a saved quiz and replaces its score`; `clears a quiz whose saved option left that question` (an option id moved to another question also clears); `clears a quiz the check refuses with 422`; `network failure during re-check returns retry and assigns nothing`; `disabled and unavailable kinds from the exact 403 details`; `a throwing storage means a fresh start`.
  - `previewState.test.ts`: `saves only while the preview snapshot is loaded`; `the key is per user and version`; `startOver stops saving, bumps the generation, clears drafts and storage, then loads the course page` (mock `location.assign`); `isPreviewPath`.
- [ ] **Step 2: Run** `npm test -- src/tests/previewSource.test.ts src/tests/previewColdLoad.test.ts src/tests/previewState.test.ts` — Expected: FAIL (modules missing).
- [ ] **Step 3: Implement** the four modules as in Interfaces.
- [ ] **Step 4: Run** the three files — Expected: PASS. Then the whole suite to `t4-fe.txt`, `npm run check`, the gate — Expected: all green.
- [ ] **Step 5: Review loop and commit** (`feat(preview): tab-only state, preview source and cold load`).

### Task 5: Browser — preview pages, links, App wiring

**Files:**
- Create: `frontend/src/components/preview/PreviewFrame.svelte`, `frontend/src/components/preview/PreviewBar.svelte`, `frontend/src/pages/PreviewCourseView.svelte`, `frontend/src/pages/PreviewSequencePlayer.svelte`, `frontend/src/lib/preview/previewLinks.ts`
- Modify: `frontend/src/routes.ts` (two routes, `auth: true`, components `PreviewCourseView`, `PreviewSequencePlayer`), `frontend/src/App.svelte` (component map; header and footer hidden on preview paths; the leave rule)
- Test: `frontend/src/tests/PreviewFrame.svelte.test.ts`, `frontend/src/tests/previewLinks.test.ts`, `frontend/src/tests/App.preview.svelte.test.ts`

**Interfaces:**
- Consumes: Tasks 3-4 (`registerStudentSource`, `createPreviewSource`, `coldLoad`, `startSaving`, `startOver`, `previewKey`, `previewMeta`, `isPreviewDocument`, `isPreviewPath`).
- Produces:
  - `previewLinks.ts`: `previewHref(href: string, courseSlug: string, versionId: number): string | null` (`/courses/{slug}` → `/preview/v/{vid}`; `/courses/{slug}/seq/{id}` plus any `#…` → `/preview/v/{vid}/seq/{id}#…`; anything else null); `installPreviewLinks(courseSlug: string, versionId: number): void` — capture-phase `click` on `document`: a same-course link → `preventDefault` and in-app `navigate(previewHref)`; any other same-origin app link → `preventDefault` and `location.assign(href)`; `pointerdown` and `focusin` rewrite the `href` attribute of same-course links so ⌘-click, middle-click and the status bar show the preview address.
  - `PreviewFrame.svelte` (props `versionId: string`, `children: Snippet<[string]>` receiving the course slug): parse `versionId` (not a positive integer → "not available", no request); if `!isPreviewDocument()` → `location.replace(location.href)` and show only an "Open the preview" button doing the same (no cold load, nothing registered; `location.replace` gives the history spec rev 5 asks for, `[previous page, preview]`); else if the store lacks `preview:{vid}` loaded for `session.user.id` → `coldLoad`; on success, once per page: `registerStudentSource(createPreviewSource(vid))`, `installPreviewLinks(content slug, vid)`, `startSaving(key, vid)` (a later cold load only refills the store; a different `versionId` in the same page → `location.assign` of the address); render `PreviewBar` and `children('preview:' + vid)`; errors per the Global Constraints strings, with a **Try again** button for `retry`.
  - `PreviewBar.svelte` (props `courseName`, `label`, `onStartOver`): the two bar sentences and a **Start over** button.
  - `PreviewCourseView` renders `<PreviewFrame {versionId}>{#snippet children(slug)}<CourseView courseSlug={slug} />{/snippet}</PreviewFrame>`; `PreviewSequencePlayer` likewise with `<SequencePlayer courseSlug={slug} {sequenceId} />`.
  - `App.svelte`: header hidden when `isPreviewPath(currentRoute.path)`; footer hidden for both preview components; `leavePreview = isPreviewDocument() && !isPreviewPath(currentRoute.path) && currentRoute.path !== '/login'` → render no page component and `location.assign(path + search + hash)` at once; while waiting (a cancelled prompt) show only a link to that address.

- [ ] **Step 1: Write the failing tests** (mount/unmount/flushSync; mock `../lib/api`; set the document flag with `__setPreviewDocumentForTests`; stub `location.replace`/`assign`):
  - `PreviewFrame.svelte.test.ts`: `in an ordinary document the frame registers nothing and replaces the location`; `a cancelled replace leaves only the Open the preview button`; `cold load success shows the bar and the course with no Back to courses`; `disabled, unavailable and malformed addresses show their sentences and no app button`; `retry shows Try again and loads again`; `the frame cold-loads again when the store was cleared by a 401` (assign `currentCourse.value = null`, remount: content fetched again, saved answers back, the source registered only once); `Start over clears and reloads`; `no student requests in a preview session` (after loading the course, opening a sequence, reading a page, submitting and revealing a quiz: no `api` call to `/my-version`, `/my-teachers`, the mini-project lists, `/api/versions/*/content`, `/api/versions/*/state`, `/track`, `/submit`, `/reveal`); `every base-path site stays in the preview` (sequence link, Next/Previous across sequences, Finish, crumb, Back to course: each navigates under `/preview/v/{vid}`); `a draft sequence with no items and a draft quiz with no questions render`; `run-only parts never show` (no deadlines, teachers card or mini-project link).
  - `previewLinks.test.ts`: `previewHref` table (course page, sequence with `#item=`, other course → null, mini-project → null, external → null); `same-course click navigates in-app to the preview address`; `other app link does a full page load`; `pointerdown and focusin rewrite the href`.
  - `App.preview.svelte.test.ts`: `header and footer hidden on preview paths`; `leaving the preview sends no student request` (a preview document on a sequence with a page item tracking time; navigate to `/courses`: no page component mounts, `location.assign('/courses')` called, and the torn-down page's flush reaches no `/track`); `the sign-in page is the one in-app exit` (navigate to `/login`: Login renders, no assign); `an ordinary document is unaffected` (flag false: `/courses` renders CourseList as today).
- [ ] **Step 2: Run** the three files — Expected: FAIL.
- [ ] **Step 3: Implement** as in Interfaces. Before editing `App.svelte`, check whether `scripts/visual-refresh-gate.sh` pins its markup; keep any pinned line unchanged.
- [ ] **Step 4: Run** the three files — Expected: PASS. Whole suite to `t5-fe.txt`, `npm run check`, the gate — Expected: all green, no existing test or gate line edited.
- [ ] **Step 5: Review loop and commit** (`feat(preview): preview pages in a document of their own`).

### Task 6: The editor link

**Files:**
- Modify: `frontend/src/pages/editor/VersionEditPage.svelte` (the link in the heading row)
- Test: `frontend/src/tests/VersionEditPage.preview.svelte.test.ts`; new lines in `frontend/scripts/visual-refresh-gate.sh` only if the link needs its own check

**Interfaces:**
- Consumes: the preview routes (Task 5).
- Produces: an `<a>` "Live preview" with an inline SVG new-tab icon (no arrow characters: the gate's emoji scan covers this file), `target="_blank"`, `rel="noopener"`, `href` = `/preview/v/${vid}/seq/${routeSid}` when a sequence is open in the editor, else `/preview/v/${vid}`; not rendered while the version is disabled.

- [ ] **Step 1: Write the failing tests**: `shows Live preview with target _blank and rel noopener`; `links to the open sequence when there is one`; `is absent while the version is disabled`; `the icon is an svg, not a text arrow`.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** the link in the heading row, styled with existing tokens (the look is the builder's call within the visual-refresh tokens).
- [ ] **Step 4: Run** the file, the whole suite to `t6-fe.txt`, `npm run check`, the gate — Expected: all green; if the gate's VersionEditPage sweep flags the new markup, adjust the markup (or add a new gate line for the link), never edit an existing gate line.
- [ ] **Step 5: Review loop and commit** (`feat(editor): Live preview link opens the version in a new tab`).

### After the tasks

- Whole-branch review (fresh Opus + Fable) of `ceb0ab3b..HEAD`, fixes through the same loop; Codex once both are clean.
- Browser pass per the spec's "Manual browser pass": Chrome checks by me with agent-browser on the dev servers (never on the network), Safari-only checks to the owner one step at a time.
- Merge only on the owner's OK; never push.
