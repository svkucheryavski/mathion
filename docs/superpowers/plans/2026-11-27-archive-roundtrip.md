# Archive Round Trip Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every course version Download makes uploads again on the same server: Upload accepts whatever the platform holds (old content becomes notes), and Download runs Upload's own check.

**Architecture:** `check_archive` returns `reasons` (blocking) and `notes` (imported as is). A new route stores archive files under their exact names. Download builds the same check input from the database and the disk and refuses only on a blocking reason or a size cap the browser applies. The browser reader drops the site limits and applies the 55 MB cap.

**Tech Stack:** FastAPI, SQLAlchemy 2, Postgres 17, pydantic; Svelte 5 runes, vitest (mount/unmount/flushSync).

**Spec:** `docs/superpowers/specs/2026-11-27-archive-roundtrip-design.md` (rev 3, approved `155b082c`).

## Global Constraints

- MB means 1 048 576 bytes; GB means 1024 MB.
- Caps, one value each side: 55 MB per file; 20 000 files; 40 MB course text, by the `mathion-course.json` entry as written (`indent=2`) and by the compact body `{document, files}` in UTF-8 (`json.dumps(..., separators=(",", ":"), ensure_ascii=False)` = `JSON.stringify`); 5 GB unpacked, counted as the reader counts the tar stream.
- Name shape: `^[a-z0-9-]+\.[a-z0-9]+$`, at most 255 characters, extension (as written, lowercase) in `ALLOWED_EXTENSIONS`.
- Empty file: no bytes, or only whitespace (`bytes.strip()` / the reader's `WHITESPACE`), at any size; scans stop at the first non-whitespace byte.
- Duplicate, the editor and the Open edX import keep their rules and routes.
- No new dependencies. Python via `backend/.venv`. One-line code comments. Reasons keep today's wording.
- Ruling (plan): the name shape and the extension are Check reasons, given before any upload; the reader does not copy `ALLOWED_EXTENSIONS`. It applies the caps Check cannot see (empty files, file count, text, unpacked size) and the 55 MB cap, which it needs anyway so as not to buffer such a file.

## Review Focus

1. Site limits changed between Check and Build: notes may differ, but nothing that was a note becomes a refusal (Build ignores site limits).
2. Two sessions using the new file route and Delete on the same unfinished draft: the advisory lock serialises them; a file never lands in a deleted folder.
3. A hand-made archive with names that differ only by case (`a.png`, `A.png`): blocked by the shape, never two rows for one disk file.
4. A file over 55 MB in the reader: refused without buffering its bytes.
5. Download of a version whose disk file was truncated or emptied: 409 with Check's sentence, before any byte.

---

### Task 1: The check returns reasons and notes

**Files:**
- Modify: `backend/mathion/archive/importing.py` (`ArchiveFileEntry`, `Checked`, `_item`, `_rules`, `_files`, `check_archive`; new constants)
- Modify: `backend/mathion/schemas.py` (`ArchiveCheckResponse` gets `notes: list[str]`)
- Modify: `backend/mathion/api/archive_import.py` (`check` passes `notes`)
- Test: `backend/tests/test_archive_import_check.py`, `backend/tests/test_archive_import_build.py`

**Interfaces:**
- Produces: in `importing.py`: `ARCHIVE_FILE_MAX = 55 * MB`, `UNPACKED_MAX = 5 * 1024 * MB`, `TEXT_MAX = 40 * MB`, `MAX_FILES = 20000` (exists), private `_NAME_SHAPE` used only with `fullmatch`; `file_name_reason(name: str) -> str | None` (shape, length, extension; the sentence or None; the only way to test a name); `file_size_reason(name: str, size: int) -> str | None` (empty by listed size, over 55 MB); `EMPTY_FILE = "The file {name} is empty."` used as `EMPTY_FILE.format(name=_q(n))`; `Checked.notes: list[str]`; `check_archive(body, limits) -> Checked` unchanged in signature.
- `ArchiveFileEntry.name`: `Field(min_length=1)` with no pattern or length (every other name becomes a reason; `MAX_BODY` bounds it).

- [ ] **Step 1: Write the failing tests** (`test_archive_import_check.py`)

```python
def test_old_content_is_a_note_not_a_reason(admin_client, db):
    # 9 blocks, a block with 9 sequences, block info with a data: image,
    # a single-choice question with two correct options, prefixed label with blocks
    cid, body = _old_content_body(admin_client, db)      # helper builds it from _source()
    out = _check(admin_client, cid, body).json()
    assert out["blocking"] is False and out["reasons"] == []
    notes = " | ".join(out["notes"])
    assert "The course has 9 blocks; the editor allows 8 per version" in notes
    assert "Block 1: it has 9 sequences; the editor allows 8 per block" in notes
    assert "Block 2: info — holds an image pasted as a data: URL, which is kept in the text but not shown" in notes
    assert "options — a single-choice question with several correct options; publishing asks for one" in notes
    assert "The label “Archive (unfinished): L” starts like an unfinished import; the draft keeps it." in notes
    assert out["summary"]["blocks"] == 9

def test_site_limits_are_notes(admin_client, db):
    cid, body = _source(admin_client, db)
    with _limits_of(db, file_mb=1, total_mb=1):           # helper sets SiteSettings rows
        body["files"][0]["size"] = 2 * 1024 * 1024
        out = _check(admin_client, cid, body).json()
    assert out["reasons"] == []
    assert "1 file is over this site's limit of 1 MB per file; it will be imported anyway." in out["notes"]
    assert any("more than this site's limit of 1 MB per course version" in n for n in out["notes"])

def test_trailing_dash_name_is_a_note(admin_client, db):
    name = "a" * 250 + "-.png"                           # 255: what sanitize_filename cut before 87a60388
    ...                                                  # list it and link it from a page
    assert out["reasons"] == [] and f"has a name an upload today would change; it keeps its name." in " ".join(out["notes"])

@pytest.mark.parametrize("name", ["A.png", "fig 1.png", ".delete-x.js", "x.PNG", "é" * 251 + ".png", "a/b.png", "n\x00.png"])
def test_names_outside_the_shape_are_reasons(admin_client, db, name):
    out = _check(...).json()                             # never a 422
    assert out["blocking"] is True and any("has a name Mathion never stores" in r for r in out["reasons"])

def test_file_over_55_mb_is_a_reason(admin_client, db):
    ...  # size 55 * MB + 1
    assert "The file “big.png” is 56 MB; an archive can carry files up to 55 MB." in out["reasons"]
```

```python
def test_build_ignores_site_limits(admin_client, db):
    # check with a file over the limit (note), lower the limit further, build → 200 (Review Focus 1)
    ...
```

Test helpers `_old_content_body`, `_limits_of` (a context manager that saves `SiteSettings` limits and restores them) and `MB` live in the test file.

Update the existing tests that pinned old refusals: `test_check_caps_blocks_and_sequences`, `test_check_stops_at_the_block_caps`, the block-info data: case and the label case in `test_check_refuses_editor_rules`/`test_check_refuses_unfinished_import_archive` (blocks present → note), `test_check_refuses_what_the_editor_refuses_about_questions` (single-choice part → note; the other two stay reasons), `test_check_refuses_files` (`Fig 1.PNG` → the shape reason; over-limit sizes → notes), `test_check_file_list_is_strict` (unsafe names → reasons, not 422). In `test_archive_import_build.py`, `test_an_unfinished_label_is_refused_at_build` becomes `test_a_prefixed_label_with_blocks_builds` (200, label kept, status "built").

- [ ] **Step 2: Run, expect failures**

Run: `backend/.venv/bin/pytest tests/test_archive_import_check.py tests/test_archive_import_build.py -q`
Expected: the new tests FAIL (`KeyError: 'notes'` or reasons present); updated tests FAIL on the old refusals.

- [ ] **Step 3: Implement**

- `check_archive` collects a second `_Reasons` for notes; `Checked.notes = notes.shown()`. The caps no longer return early.
- Note sentences, exactly: `The course has {n} blocks; the editor allows 8 per version, so no block can be added until one is removed.` / `_line(bloc, f"it has {n} sequences; the editor allows 8 per block")` / `_line((*bloc, "info"), "holds an image pasted as a data: URL, which is kept in the text but not shown")` / `_line((*qloc, "options"), "a single-choice question with several correct options; publishing asks for one")` / `{n} file is|files are over this site's limit of {mb} MB per file; it|they will be imported anyway.` / `The archive's files add up to more than this site's limit of {mb} MB per course version; they will be imported anyway.` / `The file {_q(name)} has a name an upload today would change; it keeps its name.` / `The label {_q(label)} starts like an unfinished import; the draft keeps it.`
- `file_name_reason`: over 255 or outside the shape (`_NAME_SHAPE.fullmatch`) → `The file {_q(name)} has a name Mathion never stores (lowercase letters, digits and hyphens, then a dot and an extension).`; extension not in `ALLOWED_EXTENSIONS` → the existing sentence. Shape-valid names with `sanitize_filename(name) != name` → the note.
- Size 0 → `EMPTY_FILE`; size > `ARCHIVE_FILE_MAX` → `The file {_q(name)} is {ceil(size / MB)} MB; an archive can carry files up to 55 MB.`
- Kept as reasons: `UNFINISHED_ARCHIVE` (no blocks + prefix), `DATA_URLS` (item/question/version text), missing linked files, everything else in today's list.
- Build needs no change for notes (`write_archive` writes blocks, sequences, options and names as given, block info via `render_markdown`); confirm with the build test.

- [ ] **Step 4: Run, expect pass**

Run: `backend/.venv/bin/pytest tests/test_archive_import_check.py tests/test_archive_import_build.py tests/test_olx_routes.py -q`
Expected: all pass.

- [ ] **Step 5: Commit** (after Opus + Fable are clean and the owner's OK)

```bash
git add backend/mathion/archive/importing.py backend/mathion/schemas.py backend/mathion/api/archive_import.py backend/tests/test_archive_import_check.py backend/tests/test_archive_import_build.py docs/superpowers/plans/2026-11-27-archive-roundtrip.md
git commit -m "feat(archive): the check gives notes for old content instead of refusing it"
```

---

### Task 2: A file route that keeps names as they are

**Files:**
- Modify: `backend/mathion/archive/importing.py` (new `store_archive_file`)
- Modify: `backend/mathion/api/archive_import.py` (new route)
- Test: `backend/tests/test_archive_import_files.py` (new)

**Interfaces:**
- Consumes: `file_name_reason`, `EMPTY_FILE`, `ARCHIVE_FILE_MAX`, `UNPACKED_MAX` (Task 1); `lock_archive_draft` (exists; must also refuse a label without `ARCHIVE_UNFINISHED`, see below); `get_mime_type` (`mathion/assets.py`).
- Produces: `POST /api/versions/{version_id}/archive-import/files` (multipart `file`) → 201 `AssetResponse`; `store_archive_file(db: Session, version_id: int, name: str, src: BinaryIO, user_id: int) -> Asset`.

- [ ] **Step 1: Write the failing tests**

```python
def test_stores_an_old_style_name_as_it_is(admin_client, db):
    vid = _draft(admin_client, course, "Archive (unfinished): L")
    name = "a" * 250 + "-.png"
    r = _post(admin_client, vid, name, b"PNG")
    assert r.status_code == 201 and r.json()["filename"] == name and r.json()["mime_type"] == "image/png"
    assert open(os.path.join(_folder(vid), name), "rb").read() == b"PNG"

def test_ignores_site_limits_but_not_55_mb(admin_client, db):
    with _limits_of(db, file_mb=1, total_mb=1):
        assert _post(admin_client, vid, "big.png", b"x" * (2 * MB)).status_code == 201
    r = _post(admin_client, vid, "huge.png", b"x" * (55 * MB + 1))
    assert r.status_code == 400 and r.json()["detail"] == "The file “huge.png” is 56 MB; an archive can carry files up to 55 MB."

@pytest.mark.parametrize("name, data, detail", [
    ("A.png", b"P", "has a name Mathion never stores"), ("x.exe", b"P", "of a type the server does not accept"),
    ("e.csv", b" \n\t", "The file “e.csv” is empty."), ("e.csv", b"", "The file “e.csv” is empty."),
])
def test_refuses_what_the_check_blocks(admin_client, db, name, data, detail): ...   # 400, nothing on disk, no row

def test_a_name_already_present_is_409_as_the_asset_upload(admin_client, db): ...   # "Asset 'a.png' already exists in this version"

def test_only_an_empty_archive_draft_of_an_admin(admin_client, auth_client, db):
    # label without the archive prefix → 409; a draft with a block → 409; published → 409;
    # disabled → 403; another admin's course → 403; missing version → 404
    ...

def test_waits_for_the_draft_lock(admin_client, db, monkeypatch):
    # hold LOCK_NS_VERSION_INFO for vid in another session; the post blocks until it is released,
    # then a block added meanwhile makes it 409 "already has content"
    ...

def test_delete_and_upload_serialise(admin_client, db):
    # discard holds the lock; a file posted meanwhile waits, then gets 404 and leaves nothing on disk (Review Focus 2)
    ...

def test_the_draft_cap_is_5_gb(admin_client, db, monkeypatch):
    monkeypatch.setattr(importing, "UNPACKED_MAX", 10)
    assert _post(admin_client, vid, "a.csv", b"123456").status_code == 201
    r = _post(admin_client, vid, "b.csv", b"123456")
    assert r.status_code == 400 and r.json()["detail"] == "The draft's files would add up to more than 5 GB."
```

- [ ] **Step 2: Run, expect failures**

Run: `backend/.venv/bin/pytest tests/test_archive_import_files.py -q`
Expected: FAIL with 404/405 (route missing).

- [ ] **Step 3: Implement**

- Route: `course admin` via the version (as `version_body` does), `file: UploadFile`; calls `store_archive_file(db, version_id, file.filename or "", file.file, user.id)`; `ApplyRefused` → its status and detail; a refusal from the rules → 400 with the reason.
- `store_archive_file` order: name rule (no lock needed) → `lock_archive_draft` (advisory then row; add the check that the label starts with `ARCHIVE_UNFINISHED`, else `ApplyRefused(409, "This draft is not an unfinished archive import.")`) → copy `src` in 1 MB chunks to `tempfile.mkstemp(dir=..., prefix=".upload-", suffix=".tmp")`, counting bytes, refusing past `ARCHIVE_FILE_MAX`, tracking whether a non-whitespace byte was seen → empty → sum of the draft's `file_size` + this file > `UNPACKED_MAX` → flush `Asset(filename=name, file_size=n, mime_type=get_mime_type(ext), uploaded_by=user_id)` (IntegrityError → 409 `Asset '{name}' already exists in this version`) → `os.replace` → commit; remove the temp file on every failure. The temp file lives in the version folder, as `upload_asset` does.

- [ ] **Step 4: Run, expect pass**

Run: `backend/.venv/bin/pytest tests/test_archive_import_files.py tests/test_archive_import_build.py -q`
Expected: all pass.

- [ ] **Step 5: Commit** (after review and the owner's OK)

```bash
git add backend/mathion/archive/importing.py backend/mathion/api/archive_import.py backend/tests/test_archive_import_files.py
git commit -m "feat(archive): upload archive files under their own names"
```

---

### Task 3: Download runs Upload's check

**Files:**
- Modify: `backend/mathion/archive/export.py` (`ArchiveFile` gets `size`; `preflight` reads sizes and emptiness from disk and loses the three 2026-11-27 refusals; new `refuse_unless_uploadable`, `unpacked_size`)
- Modify: `backend/mathion/api/version_archive.py` (`_prepare` calls `refuse_unless_uploadable`)
- Modify: `docs/release-notes/settings-release-order.md` (one line on self-managed proxies)
- Test: `backend/tests/test_version_archive.py`

**Interfaces:**
- Consumes: `check_archive`, `ImportBody`, `ArchiveFileEntry`, caps and `EMPTY_FILE` (Task 1); `_limits(db)` (`api/olx_import.py`).
- Produces: `ArchiveFile(filename, path, mtime, size, empty: bool)`; `unpacked_size(doc_len: int, files: list[tuple[str, int]]) -> int`; `refuse_unless_uploadable(db: Session, doc: bytes, files: list[ArchiveFile]) -> None` (raises `HTTPException(409)`).

- [ ] **Step 1: Write the failing tests**

```python
def test_unpacked_size_matches_the_real_tar(tmp_path):
    # short and 255-character names, sizes 0..1025, an 8 MB document; compare with
    # len(gzip.decompress(b"".join(stream_archive(doc, files))))
    ...

def test_old_content_downloads(admin_client, db):
    # 9 blocks, block-info data: image, two correct single-choice options, archive-prefixed label
    # with blocks, a trailing-dash file name: /archive/check → 200 (the three 2026-11-27 refusals are gone)
    ...

def test_download_refuses_what_check_blocks_with_its_sentence(admin_client, db):
    # a block slug "Bad" planted in the database → 409 and the same sentence check_archive gives
    ...

def test_download_refuses_an_emptied_file(admin_client, db):
    # truncate logo.png on disk to 0 bytes, then to b"  \n" → 409 "The file “logo.png” is empty."
    ...

@pytest.mark.parametrize("cap, value, sentence", [
    ("UNPACKED_MAX", ..., "This version is too large for one archive: it unpacks to more than 5 GB."),
    ("MAX_FILES", 2, "This version is too large for one archive: it holds more than 20 000 files."),
    ("TEXT_MAX", ..., "This version is too large for one archive: its course text is over 40 MB."),
])
def test_download_applies_the_browser_caps(admin_client, db, monkeypatch, cap, value, sentence):
    # one just over → 409 with the sentence; one just under → 200 (patch the constant to sit at the real size)
    ...

def test_a_56_mb_file_is_refused_at_download(admin_client, db, monkeypatch): ...   # ARCHIVE_FILE_MAX patched small
```

Delete `test_download_refuses_what_its_upload_would_refuse` (from `fb3dff88`); keep `test_download_cuts_a_long_missing_name` and `test_refusals_are_json_before_any_byte`.

- [ ] **Step 2: Run, expect failures**

Run: `backend/.venv/bin/pytest tests/test_version_archive.py -q`
Expected: FAIL (`unpacked_size` missing; old content refused; emptied file downloads).

- [ ] **Step 3: Implement**

- `preflight` keeps dangling → missing (in that order, same sentences), then for each file `os.stat` size and an `empty` flag from reading up to the first non-whitespace byte.
- `refuse_unless_uploadable` order: file count > `MAX_FILES` first (`ImportBody`'s `max_length` would raise otherwise); an empty file → `EMPTY_FILE`; then `check_archive(ImportBody(document=json.loads(doc), files=[...]), _limits(db))` → first reason; then `len(doc) > TEXT_MAX` or the compact body > `TEXT_MAX`; then `unpacked_size(...) > UNPACKED_MAX`. Each refusal is `HTTPException(409, sentence)`. Notes are ignored. Read the caps as `importing.NAME` (module attribute), so the tests can patch them.
- `unpacked_size` mirrors `tarfile` `PAX_FORMAT` in `w|gz`: 512-byte header per entry; for a name over 100 characters, a pax header entry (512 + its records padded to 512); data padded to 512; two 512-byte end blocks; total padded to 10 240.
- `_prepare`: `files = preflight(...)`, `doc = document_bytes(...)`, `refuse_unless_uploadable(db, doc, files)`, all inside the snapshot.
- Docs line: a self-managed proxy must allow request bodies of at least 56 MB, since an imported file can be up to 55 MB whatever the site's limit.

- [ ] **Step 4: Run, expect pass**

Run: `backend/.venv/bin/pytest tests/test_version_archive.py tests/test_archive_import_check.py -q`
Expected: all pass.

- [ ] **Step 5: Commit** (after review and the owner's OK)

```bash
git add backend/mathion/archive/export.py backend/mathion/api/version_archive.py backend/tests/test_version_archive.py docs/release-notes/settings-release-order.md
git commit -m "feat(archive): Download runs the upload check, so every archive it makes uploads again"
```

---

### Task 4: The browser reads, uploads and shows notes

**Files:**
- Modify: `frontend/src/lib/archive/readArchive.ts` (drop site limits; 55 MB cap; whitespace at any size)
- Modify: `frontend/src/lib/assets.ts` (`uploadAsset` gains a `path` parameter)
- Modify: `frontend/src/lib/olx/run.ts` (`uploadAll` gains a `send` parameter)
- Modify: `frontend/src/lib/archive/importRun.ts` (`ArchiveCheck.notes`; `uploadArchive` uses the new route)
- Modify: `frontend/src/components/editor/ArchiveImportModal.svelte` (notes list; no limits read)
- Test: `frontend/src/tests/archiveRead.test.ts`, `archiveImportRun.test.ts`, `ArchiveImportModal.svelte.test.ts`

**Interfaces:**
- Consumes: route `POST /api/versions/{id}/archive-import/files` (Task 2); check response `notes` (Task 1).
- Produces: `readArchive(file: ArchiveSource, caps: ReadCaps = READ_CAPS): Promise<ArchiveRead>` (no `limits`); `ARCHIVE_FILE_MAX = 55 * MB` in `readArchive.ts`; `uploadAsset(versionId, file, signal?, path = 'assets')` posting to `/api/versions/${versionId}/${path}`; `uploadAll(..., wait, beforeAttempt, send: (versionId: number, file: File) => Promise<AssetResponse> = uploadAsset)`.

- [ ] **Step 1: Write the failing tests**

```ts
// archiveRead.test.ts
it('keeps files over the site limits; the check notes them', async () => {
  const res = await read([doc(), { path: 'assets/big.png', data: 'x'.repeat(30) }]);
  expect(res.body.files).toEqual([{ name: 'big.png', size: 30 }]);
  expect(await res.blobs.get(blobKey('static', 'big.png'))!.text()).toBe('x'.repeat(30));
});
it('refuses a file over 55 MB without keeping it', async () => {
  // ARCHIVE_FILE_MAX via caps override or a 55 MB + 1 entry
  expect(await refusal(...)).toBe('The file “big.png” is 56 MB; an archive can carry files up to 55 MB.');
});
it('refuses a whitespace-only file of any size', async () => {
  expect(await refusal([doc(), { path: 'assets/w.csv', data: ' '.repeat(2 * MB) }]))
    .toBe('The file “w.csv” in the archive is empty, so it cannot be uploaded.');
});
// archiveImportRun.test.ts
it('uploads archive files through the archive route', async () => {
  routes['POST /api/versions/7/archive-import/files'] = [{ status: 201, body: asset('a.png') }];
  ...
});
// ArchiveImportModal.svelte.test.ts
it('does not list a built draft that kept the archive prefix', async () => {
  // versions: two prefixed drafts; status built for one, empty for the other → only the empty one has Delete
});
it('lists notes under the summary and keeps Import enabled', async () => {
  await pickAndCheck(checkResponse({ notes: ['1 file is over this site’s limit of 20 MB per file; it will be imported anyway.'] }));
  expect(text('.arc-notes')).toContain('it will be imported anyway');
  expect(act('import')!.disabled).toBe(false);
});
```

Update the tests that pinned the old reader limits ("lists a file over the per-file limit without keeping its bytes", "refuses files over the version total") and the modal's limits-read tests ("Could not read the site's file limits").

- [ ] **Step 2: Run, expect failures**

Run: `cd frontend && npx vitest run src/tests/archiveRead.test.ts src/tests/archiveImportRun.test.ts src/tests/ArchiveImportModal.svelte.test.ts`
Expected: the new tests FAIL.

- [ ] **Step 3: Implement**

- Reader: remove `limits`, `kept`, `tooMuch` and the per-file early cancel; an entry over `ARCHIVE_FILE_MAX` throws before its body is read; whitespace check on every kept file, stopping at the first non-whitespace byte; the 5 GB, 20 000-file and 40 MB caps stay as they are.
- `uploadArchive` passes `send = (id, f) => uploadAsset(id, f, undefined, 'archive-import/files')`; the Open edX import keeps the default.
- Modal: stop calling `getAuthConfig` for limits; render `check.notes` as a list `.arc-notes` under `.arc-summary` (information style, not the reasons' style); Import enabled when `!check.blocking`.
- Unfinished-drafts list: a draft with the archive prefix is listed only when its `olx-import/status` is not `built` (one status call per prefixed draft when the modal opens; a failed call keeps it listed, since discard refuses a built draft anyway).

- [ ] **Step 4: Run, expect pass**

Run: `cd frontend && npx vitest run src/tests/archiveRead.test.ts src/tests/archiveImportRun.test.ts src/tests/ArchiveImportModal.svelte.test.ts src/tests/olxRun.test.ts src/tests/VersionsPage.slots.svelte.test.ts && npm run check`
Expected: all pass, 0 errors; no "Unhandled"/"Errors" line.

- [ ] **Step 5: Commit** (after review and the owner's OK)

```bash
git add frontend/src/lib/archive/readArchive.ts frontend/src/lib/assets.ts frontend/src/lib/olx/run.ts frontend/src/lib/archive/importRun.ts frontend/src/components/editor/ArchiveImportModal.svelte frontend/src/tests/archiveRead.test.ts frontend/src/tests/archiveImportRun.test.ts frontend/src/tests/ArchiveImportModal.svelte.test.ts
git commit -m "feat(archive): the upload keeps old content and shows the check's notes"
```

---

### Task 5: The round trip from every source

**Files:**
- Create: `backend/tests/test_archive_roundtrip.py`

**Interfaces:**
- Consumes: the download route, the check and build routes, the file route (Tasks 1-3); helpers `_content`, `_course`, `_draft`, `_body`, `_build` (`tests/test_archive_import_build.py`), `_build_full_source` (`tests/test_version_clone.py`), the Open edX helpers `_admin_course`, `_new_version`, `_upload_all`, `_build` (`tests/test_olx_routes.py`).
- Produces: `_round_trip(client, db, source_vid: int, target_course: int) -> int` (the built draft's id): GET `/api/versions/{id}/archive` → read the tar in Python → POST check (assert `reasons == []`) → create the archive-prefixed draft → POST each file to the new route → POST build (200).

- [ ] **Step 1: Write the tests**

```python
def test_editor_version(admin_client, db): ...            # equals Duplicate of the source
def test_open_edx_version(admin_client, db): ...           # equals Duplicate of the source
def test_duplicated_version(admin_client, db): ...         # equals Duplicate of the duplicate
def test_archive_imported_version(admin_client, db): ...   # round trip twice; equals the first draft
def test_old_rows(admin_client, db):
    # planted in the database on the editor source: two correct options on a single-choice question,
    # a 255-character trailing-dash file name linked from a page, block info with a data: image,
    # 9 blocks and a block with 9 sequences, label "Archive (unfinished): Old" with blocks,
    # files over per-file and per-version limits lowered afterwards
    # → check notes all of them, the build succeeds, and the draft's markdown, options, block info,
    #   label and files (names, bytes, types) equal the source
    ...
```

- [ ] **Step 2: Run, expect pass** (Tasks 1-4 make them pass; any failure is a gap to fix in the task that owns it, test-first)

Run: `backend/.venv/bin/pytest tests/test_archive_roundtrip.py -q`
Expected: 5 passed.

- [ ] **Step 3: Full suites**

Run: `cd frontend && npm test && npm run check` and `cd backend && .venv/bin/pytest -q`
Expected: both green, 0 type errors.

- [ ] **Step 4: Commit** (after review and the owner's OK)

```bash
git add backend/tests/test_archive_roundtrip.py
git commit -m "test(archive): every downloaded version uploads again, from every source"
```
