# Upload More File Types Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Course files, run files, the Open edX import and the course archive accept notebooks and other teaching files.

**Architecture:** Widen the one server list `ALLOWED_EXTENSIONS` and its MIME map in `backend/mathion/assets.py`; every upload path already reads it. Update the two browser copies to match.

**Tech Stack:** FastAPI, pytest (`backend/.venv`); vitest (`npm test`), `npm run check`, the visual-refresh gate.

**Spec:** `docs/superpowers/specs/2026-11-28-upload-file-types-design.md`

## Global Constraints

- New extensions, exactly: `ipynb, txt, md, json, zip, doc, docx, odt, ods, odp, rmd, qmd, tex, bib, mat`.
- MIME: `ipynb` → `application/x-ipynb+json`; `txt, rmd, qmd, tex, bib` → `text/plain`; `md` → `text/markdown`; `json` → `application/json`; `zip` → `application/zip`; `doc` → `application/msword`; `docx` → `application/vnd.openxmlformats-officedocument.wordprocessingml.document`; `odt` → `application/vnd.oasis.opendocument.text`; `ods` → `application/vnd.oasis.opendocument.spreadsheet`; `odp` → `application/vnd.oasis.opendocument.presentation`; `mat` → `application/octet-stream`.
- Still refused: `svg`, `html`, `exe`; submissions and feedback stay PDF-only; `INLINE_MIME` unchanged.
- Run files are served with the course files' `INLINE_MIME` rule (owner, after review): `inline` only for PDF and pictures, else `attachment`.
- No new dependencies; one-line comments; Python via `backend/.venv`; never two test processes at once.
- Branch `feat/upload-file-types`; Opus + Fable on the uncommitted diff until clean, owner's OK, then commit (trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`). Never push.

## Review Focus

1. A teacher uploads `Lab 1.IPYNB` (capital extension) → stored as `lab-1.ipynb`, type notebook. → test `test_upload_notebook_downloads_as_attachment`.
2. A student clicks a notebook link on a page → the file downloads, never renders. → same test checks `attachment` and `nosniff`.
3. A course with a notebook is downloaded and uploaded into another course → the notebook arrives with its bytes. → test `test_archive_with_notebook_round_trips`.
4. An Open edX export holding `lab.ipynb` → imported, not skipped. → tests `test_server_accepts_notebook_static` and the browser `readExport keeps a notebook`.
5. A student tries to submit a `.ipynb` as their mini-project → still "Submission must be a PDF". → test `test_submission_notebook_still_refused`.

---

### Task 1: Widen the allowed list

**Files:**
- Modify: `backend/mathion/assets.py` (`ALLOWED_EXTENSIONS`, `_EXTENSION_TO_MIME`); `backend/mathion/api/run_assets.py` (serve with `INLINE_MIME`)
- Modify: `frontend/src/lib/runAssets.ts`, `frontend/src/lib/olx/readExport.ts` (the copies)
- Test: `backend/tests/test_assets.py`, `backend/tests/test_assets_api.py`, `backend/tests/test_archive_roundtrip.py`, `backend/tests/test_olx_convert.py`, `backend/tests/test_submissions.py`; `frontend/src/tests/runAssets.test.ts` (its mirror test gets the new list), `frontend/src/tests/olxReadExport.test.ts`

**Interfaces:** none new; `validate_extension` and `get_mime_type` keep their signatures.

- [ ] **Step 1: Write the failing tests**
  - `test_assets.py::test_new_teaching_types_allowed_with_their_mime`: for each new extension, `validate_extension(f"x.{ext.upper()}") == ext` and `get_mime_type(ext)` equals the Global Constraints value; `test_validate_extension_blocked` still passes as is.
  - `test_assets_api.py::test_upload_notebook_downloads_as_attachment`: upload `Lab 1.IPYNB` → 201, `filename == "lab-1.ipynb"`, `mime_type == "application/x-ipynb+json"`; GET the file as the admin → bytes equal, `content-disposition` starts with `attachment`, `x-content-type-options == nosniff`.
  - `test_archive_roundtrip.py::test_archive_with_notebook_round_trips`: a version with a page linking an uploaded `lab.ipynb` → `_round_trip` → the new version holds `lab.ipynb` with the same bytes and MIME, and the page link points at it.
  - `test_olx_convert.py::test_server_accepts_notebook_static`: a page linking `/static/lab.ipynb` with static `("lab.ipynb", 5, None)` → one upload named `lab.ipynb`, the link kept, no "type Mathion does not accept" line.
  - `test_run_assets.py::test_serve_notebook_downloads_as_attachment`: a run `lab.ipynb` is served `attachment` with `nosniff`; a run `pic.png` stays `inline`.
  - `test_evaluations.py::test_feedback_notebook_still_refused`: a `.ipynb` feedback file → 400 "feedback_file must be a PDF".
  - `test_submissions.py::test_submission_notebook_still_refused`: a `.ipynb` submission → 400 "Submission must be a PDF".
  - `runAssets.test.ts`: the mirror test lists the new extensions too; add `assetDrop accepts a notebook` if `lib/assetDrop.ts` has a test file, else assert `ALLOWED_EXTENSIONS.has('ipynb')`.
  - `olxReadExport.test.ts::readExport keeps a notebook`: an export with `static/lab.ipynb` (non-empty) → its static entry has no skip reason. The existing "matches the backend list" test then checks the copy.
- [ ] **Step 2: Run** `cd backend && .venv/bin/pytest tests/test_assets.py tests/test_assets_api.py tests/test_archive_roundtrip.py tests/test_olx_convert.py tests/test_submissions.py -q` and `cd frontend && npm test -- src/tests/runAssets.test.ts src/tests/olxReadExport.test.ts` — Expected: the new tests FAIL (type refused), `test_submission_notebook_still_refused` fails with "File extension not allowed" instead of "Submission must be a PDF".
- [ ] **Step 3: Implement** the list and MIME entries in `assets.py`, and the same extensions in both browser copies (keep their existing comments).
- [ ] **Step 4: Run** the same files — Expected: PASS. Then the full backend suite (to `.superpowers/sdd/2026-11-28-upload-file-types/backend.txt`), the full frontend suite (exit 0, no "Errors"/"Unhandled"), `npm run check` (0 errors), `zsh scripts/visual-refresh-gate.sh` (ALL PASS).
- [ ] **Step 5: Review loop, owner's OK, commit** spec + plan + code (`feat(assets): accept notebooks and other teaching files`).
