# Course Archive Upload (Part 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A course admin uploads a Mathion course archive (`.tar.gz` from Part 1) on the Versions page and gets a new draft holding exactly the archived content and files.

**Architecture:** Like the Open edX import. The browser reads the archive with the existing tar reader, sends `mathion-course.json` plus the file list to a check endpoint, creates a draft, uploads the files one by one through the normal asset upload (the Open edX import's `uploadAll` with retries), then calls a build endpoint that writes the content into the empty draft in one transaction, as duplicate does. The server never unpacks an archive. Unfinished drafts are recovered or discarded through the Open edX import's status/discard endpoints, taught the archive label prefix.

**Tech Stack:** FastAPI + SQLAlchemy 2 + PostgreSQL 17 (backend, pytest), Svelte 5 runes + TypeScript (frontend, Vitest with mount/unmount/flushSync).

**Spec:** `docs/superpowers/specs/2026-11-27-course-archive-design.md` (approved; this plan builds its "Upload" section). Part 1 (download) is merged: `backend/mathion/archive/format.py` (`ArchiveDoc`, `FORMAT = 1`, `DOC_NAME`, `ASSET_DIR`) and `archive/export.py`.

## Global Constraints

- No new Python or JavaScript dependencies; stdlib on the server, the existing tar reader and `DecompressionStream` in the browser.
- The upload path reuses the existing request size cap (`api/olx_import.py` `MAX_BODY` 45 MB) and the asset upload endpoint; no limit is raised.
- Every write follows the Open edX build's authoring rules: the draft lock (`advisory.LOCK_NS_VERSION_INFO`), the version must be an empty draft (`olx/apply.py` `_lock`).
- The Open edX import's behaviour does not change (its tests stay green unchanged, except where Task 2 names a test it extends); two rulings: a built empty export's status reads built (Task 2), and the shared upload line says "was not found in the archive" (Task 3).
- Messages in the Open edX import's style: plain sentences, files named in “curly quotes”.
- Newer archive: exactly "This archive was made by a newer Mathion. Update this server first."
- Trust sentence, exactly: "Import archives only from people you trust: interactive apps in them run in your students' browsers."
- Draft label while importing: `Archive (unfinished): <archive label>` (cut to the 200-character label limit); when built, the archive's own label.
- "What an editor would refuse" = the save rules for a draft, not for publishing: an empty quiz, a missing numeric answer, an empty sequence, an app with no script are accepted.
- A file refused during upload fails the import (Retry or Delete); it is never skipped.
- Code comments: one short plain line. Python only via `backend/.venv`. Frontend tests use `mount`/`unmount` from svelte, not @testing-library.
- Never stage `logo.png` or `favicon.svg`.

## Review Focus

1. A NUL character or a lone surrogate anywhere in `mathion-course.json` (a title, Markdown, an option) → refused at check with its place named; never a 500 at build. Pinned in Task 1 (`test_check_refuses_nul_and_lone_surrogate`).
2. A hand-edited archive: a `video_url` of `javascript:…`, a `script` naming a non-`.js` file or a file not in the archive, a file name that upload would rename (`Fig 1.PNG`) → refused at check, since links would break or script would run. Pinned in Task 1.
3. Network lost or the page left mid-import → the unfinished archive draft is listed in the modal with Delete, and a status call never calls a built archive draft "empty" (a built archive with no blocks included). Pinned in Task 2 (`test_status_built_archive_without_blocks`).
4. A file in the draft whose size differs from the archive's (someone uploaded a same-named file meanwhile) → build refuses, naming the file; nothing is written. Pinned in Task 2.
5. Round trip: an archive of a version with every item and question type, info texts and used and unused files, imported into another course, equals a duplicate of that version (text, order, files, rendered HTML up to the version id in file URLs). Pinned in Task 2 (`test_round_trip_equals_duplicate`).

---

### Task 1: Check an archive (server)

**Files:**
- Create: `backend/mathion/archive/importing.py`
- Create: `backend/mathion/api/archive_import.py`
- Modify: `backend/mathion/main.py` (include the router next to `version_archive_router`)
- Modify: `backend/mathion/schemas.py` (add `ArchiveCheckResponse`)
- Test: `backend/tests/test_archive_import_check.py`

**Interfaces:**
- Consumes: `ArchiveDoc`, `FORMAT` from `archive/format.py`; `capped_body`, `olx_course_admin`, `_parse`, `MAX_ERRORS` from `api/olx_import.py` (import them; do not copy); `Limits` from `olx/files.py`; `sanitize_filename`, `ALLOWED_EXTENSIONS` from `assets.py`; `extract_asset_filenames` from `markdown.py`; `load_site` from `site_settings.py`.
- Produces:
  - `ARCHIVE_UNFINISHED = "Archive (unfinished): "` in `archive/format.py` (so `api/olx_import.py` can import it without a cycle).
  - `class ArchiveFileEntry(BaseModel)`: `name: str` (1..255, no NUL, `/` or `\`), `size: int` (≥ 0); `extra="forbid"`.
  - `class ImportBody(BaseModel)`: `document: dict[str, Any]`, `files: list[ArchiveFileEntry]` (max 20000); `extra="forbid"`.
  - `@dataclass class Checked`: `doc: ArchiveDoc | None`, `reasons: list[str]`, `summary: dict[str, int]` (keys `blocks sequences items videos pages apps quizzes files bytes`, as the Open edX `CheckSummary`), `course_name: str`, `label: str`, `made_by: str`, `max_quiz_attempts: int`.
  - `def check_archive(body: ImportBody, limits: Limits) -> Checked` — pure, no DB.
  - `POST /api/courses/{course_id}/archive-import/check` → `ArchiveCheckResponse`: `blocking: bool`, `reasons: list[str]`, `summary`, `course_name`, `label`, `made_by`, `max_quiz_attempts`.

`check_archive` rules, in order (stop after a step that leaves no document):
1. `document["format"]` not an int (bool is not an int) or < 1 → "This file is not a Mathion course archive."; > `FORMAT` → the newer-Mathion sentence.
2. NUL characters and lone surrogates anywhere (named by place; stop if any).
3. `ArchiveDoc.model_validate_json(json.dumps(document), strict=True)` (strict: `true` is not 1, `"3"` is not 3); over `MAX_ERRORS` errors → one line with the count, never expanded; otherwise each error becomes `"<where>: <field> — <msg>"` where `<where>` reads `loc` as "Block 2 › Sequence 1 › Item 3 › Question 1 › Option 2" (1-based) or "Version"/"Course".
4. Editor rules: at most 8 blocks and 8 sequences per block (`api/blocks.py`); label stripped 1..200; `max_quiz_attempts` 1..10; titles 1..200; slugs fully match `^[a-z0-9]+(?:-[a-z0-9]+)*$`, ≤ 80, unique among siblings; item `type` in the four types; `interactive_app` has `content_md` None (a `video_url` on an app is kept, as duplicate keeps it); a video has a `video_url` and a page a `content_md` (empty text allowed), as every editor save requires; block `info` holds no pasted data: image; non-apps have `script` None; `video_url` ≤ 500 and starts with `http://` or `https://`; question `type` in the four types, `text_md` non-empty, `correct_text` ≤ 500, `precision` 0..10, `correct_numeric` finite, under 10^10, with ≤ 10 decimals; option `text` 1..500; course `name` ≤ 200 and `made_by` ≤ 100 (both shown back).
5. Files: name == `sanitize_filename(name)`, extension in `ALLOWED_EXTENSIONS`, unique, `size` ≥ 1 and ≤ `limits.max_file_bytes`; sum ≤ `limits.max_total_bytes`; each `script` names a listed `.js` file.
6. Echoed values (keys, types, names) cut to 100 characters; at most `MAX_ERRORS` reasons plus "… and N more problems".
7. Every name from `extract_asset_filenames` over version `info_md`, item `content_md`, question `text_md`/`explanation_md` is a listed file → else "The course links to files the archive does not hold: “a.png”, “b.png”." (at most 20 names, then ", and N more"); pasted data: images get their own sentence.
8. Label starts with `ARCHIVE_UNFINISHED` or the Open edX `UNFINISHED`: with no blocks → "This archive holds an unfinished import, not a course."; with blocks → "The label “<label>” marks an unfinished import; rename the version and download it again." (the build keeps the label, so the draft would read as unfinished; Task 4 ruling).

The endpoint: `course_body`-style dependency (admin check before the body streams), `_parse(ImportBody, raw)`, `limits` from `load_site`, `db.rollback()` before the pure check.

- [ ] **Step 1: Write the failing tests** in `test_archive_import_check.py`, building documents from `build_document` of `_build_full_source` (from `tests/test_version_clone.py`) dumped with `model_dump(mode="json")`:
  - `test_check_summarises_a_good_archive`: 200, `blocking` false, `reasons == []`, summary counts equal the source's (4 item types, quiz count 1, files 7, bytes = sum of sizes), `label == "L"`, `course_name == "F"`.
  - `test_check_refuses_newer_format`: `format: 2` → reasons `== ["This archive was made by a newer Mathion. Update this server first."]`.
  - `test_check_refuses_not_an_archive`: `format` missing, `"1"`, `true`, `0` → "This file is not a Mathion course archive.".
  - `test_check_refuses_unknown_key`: an extra key on an item → one reason starting "Block 1 › Sequence 1 › Item 1".
  - `test_check_refuses_nul_and_lone_surrogate` (Review Focus 1): `"\x00"` in a question's `text_md`, `"\ud800"` in a block title → both reasons, each naming its place.
  - `test_check_refuses_editor_rules`: duplicate sibling slug, `video_url` `javascript:alert(1)`, script `sp.png`, script `missing.js`, `precision` 11, option text `""` → one reason each.
  - `test_check_refuses_files`: `Fig 1.PNG`, `a.exe`, duplicate name, size 0, size over `max_file_bytes`, total over `max_total_bytes`, a linked file not listed → one reason each, names in “curly quotes”.
  - `test_check_accepts_half_written_draft`: an empty quiz, a numeric question with `correct_numeric` None, an empty sequence, an app with `script` None → not blocking.
  - `test_check_refuses_unfinished_import_archive`: label `Archive (unfinished): X`, no blocks → the unfinished sentence; same label with a block → not blocking.
  - `test_check_needs_course_admin` and `test_check_body_cap`: a non-admin gets the same answer as the Open edX check; a body over 45 MB → 413.
- [ ] **Step 2: Run** `cd backend && .venv/bin/pytest tests/test_archive_import_check.py -q` — Expected: FAIL (module/route missing).
- [ ] **Step 3: Implement** `archive/importing.py` (`ImportBody`, `ArchiveFileEntry`, `Checked`, `check_archive`, `ARCHIVE_UNFINISHED`), `api/archive_import.py` (router, check endpoint), `ArchiveCheckResponse`, router include.
- [ ] **Step 4: Run** the same command — Expected: PASS; then the backend suite `.venv/bin/pytest -q` — Expected: all pass.
- [ ] **Step 5: Commit** (owner OK first): `git add backend/mathion/archive/format.py backend/mathion/archive/importing.py backend/mathion/api/archive_import.py backend/mathion/main.py backend/mathion/schemas.py backend/tests/test_archive_import_check.py docs/superpowers/plans/2026-11-27-course-archive-upload.md` — `feat(archive): check an uploaded course archive`.

### Task 2: Build an archive into a draft (server)

**Files:**
- Modify: `backend/mathion/archive/importing.py` (add `write_archive`)
- Modify: `backend/mathion/api/archive_import.py` (build endpoint)
- Modify: `backend/mathion/olx/apply.py` (rename `_lock` → `lock_empty_draft`, no behaviour change)
- Modify: `backend/mathion/api/olx_import.py` (status/discard know both prefixes)
- Test: `backend/tests/test_archive_import_build.py` (archive drafts' status/discard too); extend `backend/tests/test_olx_routes.py` only for the status rule below (a built Open edX export with no blocks is built).

**Interfaces:**
- Consumes: Task 1's `ImportBody`, `check_archive`, `ARCHIVE_UNFINISHED`; `version_body` (admin + not disabled) from `api/olx_import.py`; `lock_empty_draft`, `ApplyRefused` from `olx/apply.py`; `render_with_assets`, `sync_asset_references`, `sync_script_reference`; `render_markdown`; `bump_content_updated_at`; `commit_delete`.
- Produces:
  - `def write_archive(db: Session, version_id: int, doc: ArchiveDoc, files: list[ArchiveFileEntry]) -> list[str]` — writes in the caller's transaction, returns script files to unlink after commit (as `olx.apply.apply`).
  - `POST /api/versions/{version_id}/archive-import/build` (body `ImportBody`) → `{"label": str}`; blocked → 409 `{"detail": "The import is blocked: <first reason>"}`.
  - `UNFINISHED_PREFIXES: tuple[str, str]` in `api/olx_import.py` (Open edX first).

`write_archive`: advisory lock `LOCK_NS_VERSION_INFO` then `lock_empty_draft` (as `olx.apply.apply`); every listed file must be an `Asset` of the version with the listed size, else `ApplyRefused(409, "These files of the archive are not in the draft as checked: " + names)`; extra assets in the draft are left alone. Content is written exactly as `api/version_clone.py` `clone_version_content` writes it, with order numbers 1, 2, 3 by list position: block `info_html = render_markdown(info)`; app items get `script_url` + `sync_script_reference`; other items get `content_md`, `content_html = render_with_assets`, `sync_asset_references(..., {"item_id": …})`; questions and options likewise. Then version `info_md`, `info_html = render_with_assets`, `sync_asset_references(db, vid, [info_md], {"info_version_id": vid})`, `max_quiz_attempts`, `label` = the archive label stripped, `bump_content_updated_at`.

Status/discard (`api/olx_import.py`): an unfinished draft is a created draft whose label starts with one of `UNFINISHED_PREFIXES`. `status` answers `built` when the version has a block **or** its label starts with neither prefix (read the label with the lock); `discard` refuses (`KEPT`) as today but with either prefix.

- [ ] **Step 1: Write the failing tests** in `test_archive_import_build.py` (helpers: a second course the same admin administers; `_import(admin_client, course_id, body, blobs)` that creates a draft with `Archive (unfinished): …`, uploads each file via `/api/versions/{id}/assets`, and posts build):
  - `test_round_trip_equals_duplicate` (Review Focus 5): source from `_build_full_source` plus one unused file; archive = `build_document` + the files' bytes; import into the second course; duplicate the source; a `_content(db, vid)` snapshot (blocks/sequences/items/questions/options in order with every field, rendered HTML with the version id in file URLs normalised, version info/label/attempts, asset names + sizes + bytes, asset reference rows by owner kind) of both is equal, except the label is the archive's `L`.
  - `test_build_refuses_blocked_document`: a newer `format` → 409 with "The import is blocked: This archive was made by a newer Mathion. Update this server first."; the draft stays empty.
  - `test_build_refuses_a_missing_or_resized_file` (Review Focus 4): one listed file not uploaded → 409 naming it; one uploaded with other bytes of another size → 409 naming it; no block written.
  - `test_build_refuses_non_empty_or_published`: second build into the same draft → 409 "This draft already has content; import into a new draft"; a published version → 409.
  - `test_build_needs_course_admin_and_enabled`: non-admin as the Open edX build; disabled → 403.
  - `test_status_built_archive_without_blocks` (Review Focus 3): an archive with no blocks and label `Kept` built → `/olx-import/status` says `built`, `/olx-import/discard` → 409.
  - `test_status_and_discard_unfinished_archive_draft`: an empty draft labelled `Archive (unfinished): X` → status `empty`, discard 204 and its asset folder removed.
- [ ] **Step 2: Run** `cd backend && .venv/bin/pytest tests/test_archive_import_build.py -q` — Expected: FAIL.
- [ ] **Step 3: Implement** `write_archive`, the build endpoint (parse, check, 409 when blocking, `write_archive`, commit, `commit_delete(removed)`, rollback on `ApplyRefused` → its status/detail), the `_lock` rename, and the status/discard prefix rule.
- [ ] **Step 4: Run** the task's tests, then `tests/test_olx_routes.py`, then the backend suite — Expected: all pass.
- [ ] **Step 5: Commit** (owner OK first): `feat(archive): build an uploaded course archive into a draft`.

### Task 3: Read an archive and run its import (browser lib)

**Files:**
- Modify: `frontend/src/lib/olx/readExport.ts` (export `open` as `openArchive` and `cleanPath`, `isOsJunk`, `READ_CAPS` already exported; no behaviour change)
- Create: `frontend/src/lib/archive/readArchive.ts`
- Create: `frontend/src/lib/archive/importRun.ts`
- Test: `frontend/src/tests/archiveRead.test.ts`, `frontend/src/tests/archiveImportRun.test.ts`

**Interfaces:**
- Consumes: `readTar`, `TarError`; `openArchive`, `cleanPath`, `isOsJunk`, `ReadError`, `READ_CAPS` from `readExport.ts`; `createDraft`, `uploadAll`, `markPresent`, `buildStatus`, `discardDraft`, `BuildOutcome`, `UploadProgress` from `lib/olx/run.ts`; `blobKey`, `ImportLimits`, `ArchiveSource`, `PlannedUpload`, `CheckSummary` from `lib/olx/types.ts`.
- Produces:
  - `type ArchiveFile = { name: string; size: number }`; `type ImportBody = { document: unknown; files: ArchiveFile[] }`; `type ArchiveRead = { body: ImportBody; blobs: Map<string, Blob> }`.
  - `readArchive(file: ArchiveSource, limits: ImportLimits, caps?: ReadCaps): Promise<ArchiveRead>` — throws `ReadError` with a sentence.
  - `type ArchiveCheck = { blocking: boolean; reasons: string[]; summary: CheckSummary; course_name: string; label: string; made_by: string; max_quiz_attempts: number }`.
  - `ARCHIVE_UNFINISHED = 'Archive (unfinished): '`; `unfinishedLabel(label: string): string` (prefix + label cut by code points to fit 200, trailing spaces trimmed).
  - `checkArchiveImport(courseId: number, body: ImportBody): Promise<ArchiveCheck>`.
  - `plannedUploads(files: ArchiveFile[]): PlannedUpload[]` (`kind: 'static'`, source = target = name).
  - `buildArchiveImport(versionId: number, body: ImportBody): Promise<BuildOutcome>` — as `runBuild`: 2xx with a string `label` → `{ kind: 'done', report: [], label }`, other 2xx → `committed-unknown`, status 0 or ≥ 500 → `buildStatus(versionId)`, else `failed` with the server's sentence and `canDiscard` unless 403/404.

`readArchive` rules (the server answers a bad file name or a lone surrogate with a bare 422, so the reader must refuse them first): skip non-file entries and OS junk; a lone surrogate anywhere in the JSON → "mathion-course.json holds text that is not valid, so the archive cannot be imported."; an unsafe path → "The archive has an entry with an unsafe path, so it was not read."; `mathion-course.json` at the top, read as UTF-8 text (over `caps.jsonBytes` → "The course text is too large to send (over 40 MB), so it cannot be imported."; not JSON → "mathion-course.json is damaged, so the archive cannot be imported."; twice → same damaged sentence); `assets/<name>` with no further `/` → a file (twice → "The archive holds the file “x” twice."); a file over `limits.maxFileBytes` is listed but not buffered; the running total over `limits.maxTotalBytes` → the Open edX total sentence reworded for an archive; an empty or whitespace-only file (< 1 MB) → "The file “x” in the archive is empty, so it cannot be uploaded."; more than `caps.fileEntries` files → too many files; anything else → "The archive holds “path”, which is not part of a Mathion course archive."; no `mathion-course.json` → "This file is not a Mathion course archive. Pick a .tar.gz file made by Download on a version."; truncated/damaged/unreadable/no-gzip as the Open edX reader with archive wording. Files sorted by name.

- [ ] **Step 1: Write the failing tests.** `archiveRead.test.ts` builds archives in memory (reuse the tar/gzip builders from `olxReadExport.test.ts`): good archive → document parsed, files sorted with sizes, blobs keyed `blobKey('static', name)`; each refusal above gives its sentence; `.DS_Store` and `__MACOSX/…` skipped; an over-limit file listed but no blob. `archiveImportRun.test.ts` (mock `api`): `unfinishedLabel` of a 200-character label is 200 code points with no split surrogate; `checkArchiveImport` posts to `/api/courses/3/archive-import/check`; `buildArchiveImport` maps 200/409/404/403/500 (500 → status call) as above; `plannedUploads` shape. Plus: `uploadAll` with `linked` = every name turns a 415 into `failed` (never `refused`).
- [ ] **Step 2: Run** `cd frontend && npm test -- src/tests/archiveRead.test.ts src/tests/archiveImportRun.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** the two modules and the `readExport.ts` exports.
- [ ] **Step 4: Run** the task's tests, `src/tests/olxReadExport.test.ts`, then `npm test` and `npm run check` — Expected: all pass, check at its baseline.
- [ ] **Step 5: Commit** (owner OK first): `feat(archive): read a course archive and run its import in the browser`.

### Task 4: "Import a Mathion archive" (browser UI)

**Files:**
- Create: `frontend/src/components/editor/ArchiveImportModal.svelte`
- Modify: `frontend/src/pages/editor/VersionsPage.svelte` (button + modal)
- Test: `frontend/src/tests/ArchiveImportModal.svelte.test.ts`; extend the Versions page test that covers the Open edX button.

**Interfaces:**
- Consumes: Task 3's lib; `OlxImportModal.svelte`'s props contract (`courseId, courseSlug, versions, onClose, onBusyChange, registerAsk`) and its building blocks (`Modal`, `Button`, `AskSlot`, `InPlaceAsk`, `repairFocus`, `getAuthConfig` limits, the nav guard).
- Produces: `ArchiveImportModal` with the same props as `OlxImportModal`.

The modal mirrors `OlxImportModal`'s stages (pick → reading → check → importing → done | failed | running) and its guard, Retry (`markPresent` then continue), Delete (`discardDraft`), Check again (`buildStatus`) and unfinished-drafts list, with these differences: title "Import a Mathion archive"; one file field (`.tar.gz,.tgz,.tar`), no app files, no report; the trust sentence under the field; the drafts list shows drafts labelled `Archive (unfinished):`; Check shows the summary line (same wording as the Open edX one) and "From “<course_name>”, label “<label>”, made by Mathion <made_by>." — or, when blocking, the reasons as a list and "This archive cannot be imported." with Import disabled; Import calls `createDraft(courseId, unfinishedLabel(label), max_quiz_attempts)`, `uploadAll(vid, plannedUploads(files), blobs, new Set(names), …)`, `buildArchiveImport`; Done says "Created the draft “<label>”." with Open the draft. The Versions page gets an "Import a Mathion archive" button after "Import from Open edX" (admins only, disabled while busy, focus returns to it on close; one import modal open at a time).

- [ ] **Step 1: Write the failing tests** (mock the lib): the button opens the modal; trust sentence shown; a good check shows the summary and enables Import; a blocking check lists reasons and disables Import; Import creates the draft with `Archive (unfinished): L`, uploads with every name linked, builds, shows "Created the draft “L”."; an upload `failed` shows Delete and no Retry, a `retry` shows Retry; only `Archive (unfinished):` drafts are listed; leaving during import asks first.
- [ ] **Step 2: Run** `cd frontend && npm test -- src/tests/ArchiveImportModal.svelte.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** the modal and the page button; run the Svelte autofixer on both files.
- [ ] **Step 4: Run** the task's tests, `npm test`, `npm run check` — Expected: all pass, check at its baseline.
- [ ] **Step 5: Browser pass:** agent-browser on the dev servers (localhost only): download a dev version, import it into another course, open the new draft and compare it with the source; then the owner's Safari steps one at a time (pick the file, Import, open the draft).
- [ ] **Step 6: Commit** (owner OK first): `feat(archive): Import a Mathion archive on the Versions page`.
