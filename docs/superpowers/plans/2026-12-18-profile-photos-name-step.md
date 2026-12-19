# Profile photos + first-sign-in name step Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ask every nameless person for a name (and an optional photo) at first sign-in, and show people's photos where the app already shows their names, only to people who see those names.

**Architecture:** Photos are small JPEGs made in the browser, cleaned by the server's own segment walker, stored in a `user_photos` table and sent by one access-checked address (plus a panel address). A shared session number in `lib/events.ts` makes every late answer from an earlier sign-in harmless. The welcome step is a new route behind the App guard.

**Tech Stack:** FastAPI, SQLAlchemy 2, Alembic, Postgres; Svelte 5 (runes), vitest. No new packages on either side.

**Spec:** `docs/superpowers/specs/2026-12-18-profile-photos-name-step-design.md` (approved 2026-12-18). Section numbers below (§N) refer to it.

## Global Constraints

- No new Python or JS/CSS packages (owner rule).
- Code comments: one short plain line.
- Backend tests: `backend/.venv/bin/pytest`, one pytest at a time (check `pgrep -f bin/pytest` first). Frontend: `npm test` and `npm run check` (11 known warnings, 0 errors).
- Owner-fixed copy, verbatim:
  - Welcome heading "Welcome to <site name>"; text "Enter your name as your teachers should see it."
  - Under the photo: "People in your courses can see this photo: your teachers, your group, and, if you teach, your students."
  - "Choose a photo under 25 MB." · "This picture is too large. Choose a smaller photo." · "This picture can't be read. Choose a JPEG or PNG photo."
  - 409: "You are signed in as someone else now." (error code `other_account`) · 413: "The photo is too large." · 408: "The upload took too long."
- Limits: browser file 25 MB, about 60 MP; canvas 256×256, JPEG quality 0.85; server body 200 KB, square 64–512 px, 30 s read deadline.
- Avatar sizes: 24px default, 20px in the progress grid and inside running text; the Teachers tab moves from 28px to 24px.
- Every UI task gets a real-app pass on the dev servers before its commit; each task is reviewed (Opus, then Codex) on its uncommitted diff and committed only with the owner's OK.

## Review Focus

1. A photo address guessed by id (small integers) for a person whose name the viewer never sees → 404, same as "no photo" (Task 3 tests every clause's "no").
2. A real Safari/WebKit upload (APP1, APP13, DRI, restart markers) and a real Chrome one (APP2) → accepted and cleaned, never refused (Task 1 fixtures from the probe).
3. A sign-in in another tab, or Log out, while a name or photo save is pending → nothing is written to or shown for the wrong account (Task 5/7 tests).
4. A nameless student who opens a deep link (a course page, a run file) → lands on the welcome step and returns to that link (Task 7).
5. A 200-student roster → photos load lazily and a missing or failing photo shows the silhouette (Tasks 6, 9).

---

### Task 1: JPEG cleaning (server)

**Files:**
- Create: `backend/mathion/photo_jpeg.py`
- Test: `backend/tests/test_photo_jpeg.py`

**Interfaces:**
- Produces: `class PhotoRefused(ValueError)` (message = plain sentence for a 422); `clean_jpeg(data: bytes) -> tuple[bytes, int]` returning the cleaned bytes and the square side.

- [ ] **Step 1: Write the failing tests.** Build test JPEGs from segment lists (helper `_jpeg(segments, scan=b"...", side=256)`), never from the private samples.
  - `test_chrome_layout_accepted`: `e0 e2 db db c0 c4×4 da` → accepted; result has no `FFE2`; starts `FFD8 FFE0 0010 'JFIF\0'`.
  - `test_webkit_layout_accepted`: `e0 e1 ed c0 c4×4 db db dd da` with `FFD0`–`FFD7` in the scan → accepted; no `FFE1`/`FFED` in the result; `FFDD` kept.
  - `test_comment_dropped`, `test_app0_thumbnail_replaced` (an APP0 with a thumbnail → plain 16-byte JFIF).
  - `test_fill_bytes_before_marker_allowed` (`FF FF FF C4`).
  - Refused (`PhotoRefused`): no start marker; no end marker; bytes after `FFD9`; `FFC2` (progressive); two `FFDA`; `FF 01`–`FF BF` or `FF F0` before the scan; `FF` + other than `00`/`D0`–`D7`/`D9` inside the scan; non-square; side 63; side 513.
  - `test_clean_is_idempotent`: `clean_jpeg(clean_jpeg(x)[0])[0] == clean_jpeg(x)[0]` (the spec's second check).
- [ ] **Step 2:** `backend/.venv/bin/pytest -q backend/tests/test_photo_jpeg.py` → FAIL (module missing).
- [ ] **Step 3: Implement `clean_jpeg`.** One pass over the segments to the scan: allowed DQT, DHT, DRI, SOF0, APP0–APP15, COM; read the SOF0 side; drop APP1–15 and COM; write a fresh APP0 `FFE0 0010 4A46494600 0101 00 0001 0001 00 00`; then the scan to `FFD9` with only `FF00`, `FFD0`–`FFD7` and fill bytes. Run the same walk on the output before returning.
- [ ] **Step 4:** same command → PASS.

### Task 2: Storage, upload, remove, send (server)

**Files:**
- Create: `backend/alembic/versions/<rev>_user_photos.py` (down_revision `e5b8d2f4a7c1`), `backend/mathion/http_body.py`, `backend/mathion/api/photos.py`
- Modify: `backend/mathion/models_auth.py:18` (User: `photo_url` → `photo_hash: str | None`, String(16); new `UserPhoto`), `backend/mathion/schemas.py:261-272` (`UserResponse.photo_url` → `photo: str | None`), `backend/mathion/api/auth.py:32,210-215` (`_user_response_with_flags` fills `photo`; PATCH `/me` takes required `for`), `backend/mathion/api/olx_import.py:64-86` (uses the shared reader), `backend/mathion/api/superuser_users.py` (panel GET + DELETE photo), `backend/mathion/main.py` (include router), `frontend/src/components/chrome/OwnNameDialog.svelte:38` (send `?for=<session.user.id>` so name changes keep working until Task 8)
- Test: `backend/tests/test_photos_store.py`, `frontend/src/tests/OwnNameDialog.svelte.test.ts` (asserts the `for` query), `backend/tests/test_auth.py` (photo_url → photo), OLX tests unchanged and green

**Interfaces:**
- Consumes: `clean_jpeg`, `PhotoRefused` (Task 1); `branding.short_hash`; `http_cache.matches`.
- Produces:
  - `UserPhoto(user_id PK FK users ON DELETE CASCADE, data LargeBinary)`.
  - `async def capped_body(request: Request, limit: int, too_large: str, *, deadline: float | None = None) -> bytes` (413 over the limit, 400 on disconnect, 408 "The upload took too long." past the deadline).
  - `def photo_address(user: User) -> str | None` → `/api/users/{id}/photo?v={hash}` or None; `def panel_photo_address(token: str, user: User) -> str | None`.
  - `def check_for(user: User, for_id: int) -> None` → 409 `{"detail": "You are signed in as someone else now.", "error_code": "other_account"}` (use the project's existing error-code shape).
  - Routes: `POST /api/auth/me/photo?for=` (raw `image/jpeg` body), `DELETE /api/auth/me/photo?for=`, `PATCH /api/auth/me?for=`, `GET /api/users/{id}/photo` (this task: clause 1 only, `may_see_photo` arrives in Task 3), `GET` and `DELETE /api/superuser/{token}/users/{id}/photo`.

- [ ] **Step 1: Write the failing tests** in `test_photos_store.py`:
  - upload: own photo saved; `photo_hash == short_hash(cleaned)`; answer is `UserResponse` with `photo` = address; a refused JPEG → 422 with the `PhotoRefused` sentence; 200 KB + 1 → 413 "The photo is too large."; missing `for` → 422; `for` of another id → 409 `other_account`.
  - session re-read after the stream: a session destroyed while the body streams (patch the stream to destroy it mid-way) → 401; an account disabled mid-stream → 401.
  - deadline: patch the deadline to 0.01 s with a slow stream → 408.
  - remove: own DELETE clears row and hash; panel DELETE by the superuser (row lock taken) clears another's; a non-superuser on the panel route → refused as the panel refuses.
  - send (self): 200 with `Content-Type: image/jpeg`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox`, `Cache-Control: private, no-cache`, `Vary: Accept-Encoding`, weak ETag; `If-None-Match` same tag → 304 with the same headers; `*` → 304; no photo → 404 with `Cache-Control: no-store`.
  - panel GET: `no-store` (middleware) and the same type/nosniff/sandbox.
  - account deletion via the panel removes the `user_photos` row (cascade); disabling keeps it.
  - PATCH `/me` without `for` → 422; with another id → 409.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement.** Migration: create `user_photos`, add `photo_hash`, drop `photo_url`. Upload dependency pattern as OLX: `photo_owner(for_: int = Query(alias="for"), user=Depends(get_current_user), db=Depends(get_db))` checks `for`, then `db.rollback()`; `photo_body` awaits `capped_body(request, 200_000, "The photo is too large.", deadline=30)`; the plain `def` handler re-reads the session with `validate_session(db, cookie)` (401 if gone or disabled), checks `for` again, cleans, saves row + hash in one transaction. OLX callers pass their old limit and message.
- [ ] **Step 4:** run the new file, `test_auth.py` and the OLX tests → PASS; `alembic upgrade head` on the dev DB only after the owner's OK (dev data).

### Task 3: Who may see whose photo (server)

**Files:**
- Create: `backend/mathion/photo_access.py`
- Modify: `backend/mathion/api/student_mini_projects.py:50-107` (extract the run selection), `backend/mathion/api/photos.py` (use the rule)
- Test: `backend/tests/test_photo_access.py`

**Interfaces:**
- Produces: `current_run_ids(db, user_id: int) -> dict[int, int]` (course id → run id, the exact `_resolve_student_run` selection; `_resolve_student_run` now calls it); `may_see_photo(db, viewer: User, person_id: int) -> bool` (§5 clauses 1–4).

- [ ] **Step 1: Write the failing tests** (fixtures `run_world`, `seed_run_with_published_mp`, `seed_two_published_runs_same_course`, `make_user`), each asserting `GET /api/users/{id}/photo` 200 or 404:
  - allowed: self; a run teacher and the main admin seeing a student of R; a teacher seeing a fellow teacher; a co-admin who teaches R; the superuser seeing a student (clause 2); a student seeing a named, enabled teacher of their current run; a student seeing a group member (a visible MP exists); a submitter who left the group; the superuser as evaluator; an evaluator since removed as a teacher, seen by a student of that group; a disabled group's members; enrolled in version A and rostered on B's picked run.
  - refused: a co-admin not teaching R; the superuser for an account no run shows; a teacher of another run of the same course; a main admin of course A teaching a run of course B, asking for a student of another run of B; a student asking for an admin who did not evaluate their group; another group; a run without groups; no visible MP (classmate); an evaluator or submitter named only on a hidden MP (unpublished, or its block unpublished); the teacher of the run the selection did not pick (equal start dates; a disabled version); an unpublished run; an inactive enrolment; a disabled teacher; a nameless teacher.
  - `test_resolver_unchanged`: the existing `test_student_mini_projects.py` suite still passes.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement** `may_see_photo` as a few EXISTS queries (one per clause, short-circuit), with "listed work" = MiniProject → Block.published_at not null and "visible work for V" = run published, MP published, block published and in R's version (reuse `_resolve_block`'s conditions, not a copy of them in prose).
- [ ] **Step 4:** run → PASS; full backend suite in the background (log `pytest-item5-t3.log`).

### Task 4: People in answers carry `photo` (server)

**Files:**
- Modify: `run_roster.py:40-41`, `dashboard.py` (progress rows `:177-179`, `_serialize_user_ref :255`, StudentMeta `:590`), `run_teachers.py:17-23`, `student_mini_projects.py` (my-teachers `:266-294` add `user_id` + `photo`; `_serialize_member :387-393`; history `:433-440` add `submitted_by_photo`, `evaluated_by_photo`), `superuser_users.py:92` (panel address), `schemas.py` (the matching response models)
- Test: extend `test_run_roster.py`, `test_dashboard_progress.py`, `test_dashboard_submission_thread.py`, `test_dashboard_item_drilldown.py`, `test_student_mini_projects.py`, panel users tests

**Interfaces:**
- Consumes: `photo_address`, `panel_photo_address` (Task 2).
- Produces: `photo: str | None` on every person object listed in §6; my-teachers items `{user_id, full_name, photo}`.

- [ ] **Step 1:** in each test file, one test per surface: a person with a photo → `photo == f"/api/users/{id}/photo?v={hash}"`; without → `None`; the panel users row → the panel address.
- [ ] **Step 2:** run them → FAIL. **Step 3:** add the fields. **Step 4:** PASS.

### Task 5: Session number and Log out (frontend)

**Files:**
- Modify: `frontend/src/lib/events.ts`, `lib/api.ts:85-101`, `lib/assets.ts:62,103`, `lib/runAssets.ts:49,95`, `lib/evaluations.ts:61`, `lib/studentMiniProjects.ts:107`, `main.ts:15-19`, `lib/auth.svelte.ts:33-67`, `stores/session.svelte.ts:12`, `App.svelte`, `components/chrome/AppHeader.svelte:16-18`, `pages/superuser/SuperuserShell.svelte:171-189`, `lib/types.ts:11` (`photo_url` → `photo`) and the test fixtures that name `photo_url`
- Test: `frontend/src/tests/sessionNumber.test.ts`, `frontend/src/tests/logout.svelte.test.ts`

**Interfaces:**
- Produces (in `events.ts`): `sessionNumber(): number`, `bumpSession(): void`, `setSessionBusy(b: boolean)`, `emitUnauthorized(path: string, startNo: number)` (ignored when `startNo !== sessionNumber()` or busy). `clearSession()` and `verifyPin` call `bumpSession()`. `logout()` in `auth.svelte.ts`: `loggingOut` state, blocking render, POST, then clean-up, `navigate('/login', { replace: true, force: true })`, release — both callers just call it.

- [ ] **Step 1: Write the failing tests:** a quiz-style `api.post` 401 arriving after `bumpSession()` → handler not called; during Log out (POST held pending) → only the loading state renders, no header, no sign-in form, a 401 from a pending request does not navigate; after it settles (success and failure) the address is `/login`; from the panel the same.
- [ ] **Step 2:** FAIL. **Step 3:** implement; rename `photo_url` → `photo` in types and fixtures (sed, then `npm run check`). **Step 4:** `npm test` → green, 0 unhandled.

### Task 6: Avatar, photo preparation, profile requests (frontend)

**Files:**
- Create: `frontend/src/lib/photoPrep.ts`, `frontend/src/lib/profile.ts`, `frontend/src/components/profile/PhotoField.svelte`
- Modify: `frontend/src/components/ui/Avatar.svelte`, `styles/theme-default.css:102` (avatar variable to 24px), `lib/api.ts` (raw-body POST helper if missing)
- Test: `photoPrep.test.ts`, `profile.test.ts`, `Avatar.svelte.test.ts`, `PhotoField.svelte.test.ts`

**Interfaces:**
- Produces:
  - `preparePhoto(file: File): Promise<Blob>`; throws `PhotoPrepError` with the owner's sentences (25 MB; > 60 MP; unreadable, SVG, null blob, `blob.type !== 'image/jpeg'`). White fill, middle square, 256×256, quality 0.85, `imageSmoothingQuality = 'high'`, `<img>` + `decode()` (not `createImageBitmap`).
  - `profile.ts`: `saveName(forId, name)`, `savePhoto(forId, blob)`, `removePhoto(forId)`, each `skipAuthRedirect`, returning `User`; `ProfileGate` = `{ startNo, alive }` with `still(gate): boolean`, and `handleAuthError(e, gate)` (401 → `emitUnauthorized` only while `still`; 409 `other_account` → `switchAccount()` only while `still`).
  - `switchAccount()`: blocking state, `clearAllDrafts()`, `await tick()`, `location.reload()`; `session.user` is not cleared.
  - `Avatar` props: `src?: string | null`, `size?: 20 | 24`; `<img alt="" loading="lazy" decoding="async">`, silhouette when no `src` or on `error`.
  - `PhotoField`: choose / preview (round) / Choose another / Remove, the owner's sentence under it; emits `{ kind: 'new', blob } | { kind: 'remove' } | null`.
- [ ] **Step 1: failing tests** for each error sentence (mock `Image`/canvas in jsdom), Avatar fallback on `error`, `still()` false after `bumpSession()` → no write sent, 409 with `other_account` → `switchAccount` called, other 409 → not; a quiz draft pending + 409 → no `beforeunload` prompt (drafts cleared before reload).
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** `npm test`, `npm run check` → green.

### Task 7: The welcome step (frontend)

**Files:**
- Create: `frontend/src/pages/Welcome.svelte`, `frontend/src/lib/nextPath.ts`
- Modify: `routes.ts` (`{ path: '/welcome', component: 'Welcome', auth: true }`), `App.svelte` (componentMap, derived `nameStepDue`, header hidden on `/welcome` and while due), `pages/Login.svelte:56-62` (`afterLogin` uses `nextPath`)
- Test: `Welcome.svelte.test.ts`, `App.nameStep.svelte.test.ts`, `nextPath.test.ts`, `Login.svelte.test.ts` (one added case)

**Interfaces:**
- Consumes: `profile.ts`, `PhotoField`, `sessionNumber` (Tasks 5–6).
- Produces: `nextPath(raw: string | null, user: User): string` (safeNext's checks + one leading slash before and after normalising + not the sign-in or welcome route, else `defaultLandingPath(user)`).

- [ ] **Step 1: failing tests:**
  - guard: nameless on `/courses/x` → `/welcome?next=%2Fcourses%2Fx` with replace, page never mounted; not on `/login`, `/superuser/...`, a preview document, `/welcome`.
  - page: opening read with a name → `session.user` updated, address = next (replace); answer for another id → `switchAccount`; 401 → sign-in only while current; Continue: name then photo then next; photo fails → stays, Continue retries photo only, "Skip photo" leaves; Log out during save; Log out and new sign-in during photo preparation → no write afterwards; late opening 401 after a new sign-in → dropped.
  - `nextPath`: `//x`, `/courses/..//courses`, `/courses/%`, `/login/`, `/welcome?next=/x`, `/` → landing page; `/courses/x?y#z` kept.
  - Login: `/login?next=/x/..//y` → landing page, no unhandled error.
- [ ] **Step 2:** FAIL. **Step 3:** implement (one-time mount read with `untrack`, `alive` flag, gate checks after every await). **Step 4:** `npm test`, `npm run check` green.
- [ ] **Step 5: browser pass** (agent-browser, dev servers, a scratch nameless account made with the owner's OK): step at 400px and laptop, a rotated phone JPEG, a transparent PNG, Skip photo, Log out.

### Task 8: "Your profile" dialog and header (frontend)

**Files:**
- Modify: `components/chrome/OwnNameDialog.svelte` → rename to `ProfileDialog.svelte` (title "Your profile"), `components/chrome/AppHeader.svelte:13,43-50` (photo 24px before the name, hidden label ", your profile")
- Test: rename/extend `OwnNameDialog.svelte.test.ts` → `ProfileDialog.svelte.test.ts`, `AppHeader.svelte.test.ts`

- [ ] **Step 1: failing tests:** Save enabled when only the photo changed; Remove is sent at Save; photo failure after the name saved keeps the dialog with the error; 409 `other_account` → `switchAccount`; the header shows the photo and the new label.
- [ ] **Step 2–4:** FAIL → implement → green. **Step 5:** browser pass (change and remove a photo; header updates).

### Task 9: Photos on every surface (frontend)

**Files:**
- Modify: `components/runs/RunRosterTab.svelte:923-924`, `RunProgressTab.svelte:473-477` (20px, `.name-box` flex start), `DashboardSidePanel.svelte:694-715`, `SubmissionCards.svelte:21-25,42-43,76` (split `evaluatedLine`; a just-saved evaluation uses `session.user.photo`), `RunTeachersTab.svelte:135`, `components/course/CourseTeachers.svelte` + `stores/currentCourse.svelte.ts:95-96` (keep objects), `pages/MiniProjectDetailPage.svelte:553-557,623,653` (20px inline), `pages/superuser/SuperuserUsers.svelte:232`, `components/superuser/EditAccountDialog.svelte` ("Remove photo" + inline confirm, applied at once, unsaved name/email kept, row refreshed)
- Test: the matching `*.svelte.test.ts` files

- [ ] **Step 1: failing tests:** each surface renders `<img src=photo>` when `photo` is set and the silhouette when null; CourseTeachers takes objects; the Edit dialog's Remove photo sends the panel DELETE and keeps typed name/email.
- [ ] **Step 2–4:** FAIL → implement → green.
- [ ] **Step 5: browser pass** on a scratch course (owner's OK): roster, progress grid at 1400px+ and normal width, Teachers tab, course page card, mini-project page at 400px, panel Users remove. Safari look by the owner: file picker, rotation, encode; one Firefox upload.

### Task 10: Backlog and wrap-up

**Files:** `docs/backlog/profile-photos.md`, `docs/backlog/first-sign-in-name-prompt.md` (`git rm`), `docs/backlog/late-auth-answers-outside-the-app-rule.md` (`git rm`, both cases fixed here), `site/learning.html`, `site/running.html`, `docs/release-notes/profile-photos.md` (new). No new backlog items (owner rule of 2026-12-19).

- [ ] Full backend suite and `npm test` green; whole-branch review (Opus + Codex); owner OK; merge locally.
