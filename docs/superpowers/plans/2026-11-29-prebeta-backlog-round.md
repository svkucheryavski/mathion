# Pre-beta backlog round Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the five backlog items the owner chose on 2026-11-29, so the backlog is clean before the first beta.

**Architecture:** Five independent fixes, one task each. They share no code: a successful update prunes old backups (Go CLI); install, tls enable and self-update get quieter (Go CLI); the draft lock gets a wait limit and a 409 (FastAPI); the test package is swapped (Python dev deps); the archive download moves to a hidden iframe (Svelte/TS).

**Tech Stack:** Go 1.24 CLI (`cli/`), FastAPI + Postgres 17 (`backend/`, Python via `backend/.venv`), Svelte 5 + vitest (`frontend/`).

**Spec:** `docs/superpowers/specs/2026-11-29-prebeta-backlog-round-design.md` (approved 2026-11-29, `41765045`).

## Global Constraints

- Branch `feat/prebeta-backlog-round` (from main). No push, no merge without the owner's OK. Commit only after the owner's OK.
- Per task: tests first (RED → GREEN), then Opus + Fable review until clean, then Codex, then owner OK, then commit.
- No new runtime packages. The httpx → httpx2 swap is a replacement (owner, 2026-11-29).
- Each task's commit `git rm`s its backlog file in `docs/backlog/`.
- Code comments: one short plain line.
- Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Never run two test processes at once. Vitest is green only at exit 0 with no `Errors`/`Unhandled` line.
- `run_linux*.go` tests run only on Linux (CI). Locally, compile-check them with `cd cli && GOOS=linux go vet ./... && GOOS=linux go test -c -o /dev/null ./internal/selfupdate/`.

## Review Focus

1. A backups folder holding fewer than 3 backups, or other files (`.update-journal.json`, `*.tmp` leftovers, a hand-copied `notes.txt`, a `mathion-backup-…` directory): nothing but extra matching regular files is ever removed. Pinned in Task 1.
2. Two backups made in the same second (`…-v0.4.0.tar.gz` and `…-v0.4.0-2.tar.gz`): they're ordered as `SelectLatest` orders them, and the newest is never removed. Pinned in Task 1.
3. A save whose lock wait times out must not leave `lock_timeout` set for that transaction's later statements, and a save that gets the lock quickly is unchanged. Pinned in Task 3.
4. In the iframe download, the frame's own first `about:blank` load must not show an error toast, and a second download from the same frame still works. Pinned in Task 5.
5. A failing quiet step during install still shows the admin Docker's own error text. Pinned in Task 2.

---

### Task 1: A successful update keeps the newest 3 backups

**Files:**
- Create: `cli/internal/archive/prune.go`, `cli/internal/archive/prune_test.go`
- Modify: `cli/internal/archive/latest.go` (share the candidate listing and ordering with prune)
- Modify: `cli/cmd/update.go:501`, `:507` (success messages, call prune)
- Modify: `cli/cmd/update_test.go`
- Modify: `docs/self-hosting.md:27-33` ("Disk" paragraph) and the `mathion update` row of the command table; create `docs/release-notes/backup-pruning.md`
- Delete: `docs/backlog/update-backups-never-pruned.md`

**Interfaces:**
- Produces: `archive.PruneBackups(ctx context.Context, dir string, keep int, protect ...string) (removed []string, failed []PruneFailure, err error)`, where `type PruneFailure struct{ Name string; Err error }`. `removed` holds base names, newest first. `err` means the folder couldn't be listed (nothing removed) or ctx ended (`removed` holds what went before the stop).
- Produces: `const KeepBackups = 3` in `cli/cmd/update.go`.

- [ ] **Step 1: Write the failing tests** in `prune_test.go` (temp dir, `os.Chtimes` for mtimes):
  - `TestPruneKeepsNewestThree`: 5 backups with timestamps T1..T5 → `removed == [T2-name, T1-name]`, and 3 files remain.
  - `TestPruneSameSecondOrder`: `mathion-backup-20261129T111710Z-v0.4.0.tar.gz` and `…-v0.4.0-2.tar.gz` (newer mtime) plus 2 older ones, with keep=3 → the oldest is removed and both same-second files stay. With keep=1, the `-2` file (newer mtime) stays.
  - `TestPruneLeavesOtherFiles`: the folder also holds `.update-journal.json`, `mathion-backup-x.tmp`, `notes.txt`, a directory named `mathion-backup-20200101T000000Z-v0.1.0.tar.gz` and a symlink with a backup-shaped name → none of them is removed or counted.
  - `TestPruneFewerThanKeep`: 2 backups → `removed` is empty, and both remain.
  - `TestPruneProtect`: 5 backups, with the oldest passed in `protect` (a full path) → it survives, the next oldest is removed, and the folder ends with 3 + 1 files.
  - `TestPruneReportsFailure`: the folder is made read-only (`0o500`; skip when running as root) → removable files come back in `failed`, `err == nil`, and the files are still there.
- [ ] **Step 2: Run** `cd cli && go test ./internal/archive/ -run Prune`. Expected: FAIL (`PruneBackups` undefined).
- [ ] **Step 3: Implement `PruneBackups`** in `prune.go`. Factor `SelectLatest`'s readdir + regex + regular-file filter + sort into one unexported `listBackups(dir) ([]candidate, error)`, newest first; both functions use it. Prune keeps the first `keep`, skips any name whose `filepath.Join(dir, name)` equals a cleaned `protect` path, and calls `os.Remove` on the rest.
- [ ] **Step 4: Run** `cd cli && go test ./internal/archive/`. Expected: PASS, including the existing `SelectLatest` tests.
- [ ] **Step 5: Write the failing update tests** in `update_test.go`. Use the existing happy-path fixture from `TestUpdateGatePassCommits`, with `MATHION_VARLIB_DIR` set to a temp dir:
  - `TestUpdateSuccessPrunesOldBackups`: 4 older backups exist before the run → the output contains `removed 2 old backups, kept the newest 3:` and one `  removed <name>` line per removed file. The backup this run made still exists. The output doesn't contain `prune old backups manually`.
  - `TestUpdateSuccessNothingToPrune`: no older backups → the output has no `removed` line and no `prune old backups manually`.
  - `TestUpdateFailureDoesNotPrune`: the gate fails and rollback runs (fixture from `TestUpdateRollbackOnGateFailRecovers`) with 4 older backups → all of them still exist.
  - `TestUpdateCommittedPendingDoesNotPrune`: the breadcrumb removal fails (fixture from `TestUpdateGatePostRemoveWarns`) → no backup removed.
- [ ] **Step 6: Run** `cd cli && go test ./cmd/ -run 'TestUpdate'`. Expected: the new tests FAIL.
- [ ] **Step 7: Implement in `update.go`.** Add one helper, `(a *App) pruneAfterUpdate(backupPath string)`. Call it in both success branches, right after the success line (the journal is removed and the apply step has succeeded by then):
  - Call `archive.PruneBackups(ctx, varlib.BackupsDir(), KeepBackups, backupPath)`. If `varlib.ReadJournal()` reports a present journal, or returns an error, skip pruning (fail closed).
  - Exact copy. Drop `; prune old backups manually` from both success lines, so they end `(backup: <path>)`. Then, if any were removed, print `removed N old backup(s), kept the newest 3:` (singular "backup" when N == 1, "backups" otherwise), then `  removed <name>` per file. Print `could not remove <name>: <err>` to `a.Err` for each failure. An interrupt (ctx done) before pruning prints `old backups were not removed: the command was asked to stop`, and one during pruning prints `stopped removing old backups: the command was asked to stop`, both to `a.Err`. A listing or journal-read error prints `could not check old backups: <err>` to `a.Err`; a present journal prints `old backups were not removed: a recovery breadcrumb is present` to `a.Err`. None of this changes the exit code.
- [ ] **Step 8: Run** `cd cli && go test ./...`. Expected: PASS.
- [ ] **Step 9: Docs.** In `docs/self-hosting.md` "Disk", replace "Mathion never deletes backups … keep the newest" with this: after each successful update, Mathion keeps the 3 newest backups in that folder and deletes older ones; a backup you want to keep should be copied out with `sudo mathion backup --out <path>`, which is never deleted. Update the `mathion update` table row the same way. Add `docs/release-notes/backup-pruning.md`: a few lines on what changes for an admin when they first update with the new CLI. Older backups beyond the newest 3 will be removed on that first successful update, so copy any keeper out first.
- [ ] **Step 10: Review lanes, then commit** after the owner's OK:
  `git add cli/internal/archive/ cli/cmd/update.go cli/cmd/update_test.go docs/self-hosting.md docs/release-notes/backup-pruning.md && git rm docs/backlog/update-backups-never-pruned.md && git commit -m "feat(cli): a successful update keeps the newest 3 backups"`

### Task 2: Quieter install, tls enable and self-update

**Files:**
- Modify: `cli/cmd/root.go:97` (add a quiet compose call)
- Modify: `cli/cmd/install.go:230-253`, `:310-318` (use it)
- Modify: `cli/cmd/tls.go:205-241` (quiet `up`, new ending, "this server")
- Modify: `cli/cmd/install_https.go:345-363` (`waitForCertificate` takes the re-check hint)
- Modify: `cli/internal/selfupdate/run_linux.go:155`
- Test: `cli/cmd/install_resume_test.go`, `cli/cmd/install_fresh_test.go`, `cli/cmd/tls_test.go`, `cli/cmd/install_https_test.go`, `cli/internal/selfupdate/run_linux_test.go`
- Delete: `docs/backlog/install-output-noise.md`

**Interfaces:**
- Produces: `(a *App) composeQuiet(ctx context.Context, sub ...string) error`. It runs through `a.Runner.Stream` with a buffer as stdout. On success it prints nothing. On failure it writes the captured stdout and the `*compose.ExitError`'s `Stderr` to `a.Err`, then returns `fmt.Errorf("exit code %d", code)`; any other error is returned as it is.
- Changes: `waitForCertificate(ctx context.Context, domain, recheck string) bool`. The pending line becomes `  The certificate is still on its way. Open https://<domain> in a few minutes, or <recheck>.` Install passes `run sudo mathion install again to check`, which keeps today's text.

- [ ] **Step 1: Write the failing tests.** Use `compose.FakeRunner` to make `Stream` write `[+] Running 3/3` to stdout and `INFO [alembic.runtime.migration] …` to stderr:
  - `TestComposeQuietSilentOnSuccess`: `a.Out` and `a.Err` don't contain `[+]` or `INFO [alembic`.
  - `TestComposeQuietShowsOutputOnFailure`: exit 1 with stderr `no space left on device` → `a.Err` contains `no space left on device`. The error is `exit code 1`, without the stderr text repeated.
  - `TestInstallResumeIsQuiet` and `TestInstallFreshIsQuiet`: their pull/up/alembic/create-superuser calls go through `Stream`, not `Run`, and the output has no `[+]` line.
  - `TestTLSEnableEndingCertificateArrived`: `probeDomainHTTPS` is stubbed true → the output contains `  Getting the certificate … ok` and `  HTTPS is on: https://<domain>`. It doesn't contain `this host`, a backtick, or `bundled TLS enabled`.
  - `TestTLSEnableEndingCertificatePending`: `certWait = 0` and the probe is stubbed false → the output contains `or check with sudo mathion tls status.` and `  If your provider has a firewall, it must allow ports 80 and 443.`.
  - `TestTLSEnableDNSWarningSaysServer`: the DNS-lookup warning says `this server`.
  - In `run_linux_test.go`, `TestRunConfirmedPrintsVersionOnce`: answering `y` → `strings.Count(out, "cli-vA → cli-vB") == 1`, and the output still contains `self-update complete`. With `Yes` (no question asked), the arrow line still appears once.
- [ ] **Step 2: Run** `cd cli && go test ./cmd/ -run 'ComposeQuiet|InstallResumeIsQuiet|InstallFreshIsQuiet|TLSEnable'`. Expected: FAIL. Then compile-check the self-update test as in Global Constraints; it compiles, and its run is left to CI.
- [ ] **Step 3: Implement.** Add `composeQuiet` in `root.go`. Switch to it in install resume (lines 230, 245, 250, 253; leave the best-effort proxy pre-pull on `compose`, since it already reports its own note), in the fresh-install loop (line 316) and in `turnOnTLS`. Install's existing "Fix the problem shown above" message now refers to the output `composeQuiet` printed.
  - `tls enable` ending: replace `reportHTTPSReadiness()` and the 4-line report with `ok := a.waitForCertificate(ctx, o.Domain, "check with sudo mathion tls status")`. Print the firewall line only when `!ok`, then `  HTTPS is on: https://<domain>`. In the DNS warning, "this host" becomes "this server". `reportHTTPSReadiness` stays for reconcile.
  - `run_linux.go:155`: print the arrow line only when `p.Yes` (no question was asked).
- [ ] **Step 4: Run** `cd cli && go test ./... && GOOS=linux go vet ./... && GOOS=linux go test -c -o /dev/null ./internal/selfupdate/`. Expected: PASS, and the Linux build compiles.
- [ ] **Step 5: Review lanes, then commit** after the owner's OK:
  `git add cli/ && git rm docs/backlog/install-output-noise.md && git commit -m "fix(cli): quieter install, tls enable and self-update"`

### Task 3: A save waiting behind a long publish gets a 409

**Files:**
- Modify: `backend/mathion/api/draft_lock.py`
- Test: `backend/tests/test_concurrency_draft_lock.py`
- Delete: `docs/backlog/draft-lock-wait-hits-statement-timeout.md`

**Interfaces:**
- Produces: in `draft_lock.py`, `DRAFT_LOCK_WAIT = "20s"` (module constant, which tests monkeypatch) and `DRAFT_BUSY = "This version is being published or copied — try again in a moment."`. `lock_draft(db, version_id)` keeps its signature.

- [ ] **Step 1: Write the failing tests** in `test_concurrency_draft_lock.py`, using the module's `concurrency` fixture and `_tree`:
  - `test_a_save_behind_a_held_draft_lock_gets_409`: monkeypatch `DRAFT_LOCK_WAIT` to `"300ms"`. A second session holds `advisory_xact_lock(LOCK_NS_VERSION_INFO, v)` in an open transaction. `PATCH /api/items/{page}` with `{"content_md": "new"}` → `409` and `detail == DRAFT_BUSY`. After the holder releases, the same PATCH → 200, and the item holds `new`.
  - `test_lock_timeout_does_not_outlive_the_lock`: call `lock_draft` directly on an uncontended version inside a transaction, then `SHOW lock_timeout` in the same transaction → equals the value it had before the call.
- [ ] **Step 2: Run** `cd backend && .venv/bin/pytest tests/test_concurrency_draft_lock.py -q`. Expected: the first test FAILS (500 or hang to statement_timeout; set the test's own wait above 300 ms), and the second FAILS or passes. If it passes, note that in the ledger: the reset must still be kept.
- [ ] **Step 3: Implement `lock_draft`:**
  1. Read the current value: `prev = SELECT current_setting('lock_timeout')`.
  2. `SELECT set_config('lock_timeout', :wait, true)`.
  3. Take the advisory lock. On `sqlalchemy.exc.OperationalError` whose `.orig` is `psycopg.errors.LockNotAvailable`, raise `HTTPException(409, DRAFT_BUSY)`. The transaction is aborted, and the request's rollback cleans it up.
  4. On success, `set_config('lock_timeout', prev, true)`, then `db.expire_all()` as today.
- [ ] **Step 4: Run** `cd backend && .venv/bin/pytest tests/test_concurrency_draft_lock.py tests/test_concurrency_foundations.py -q`, then the full suite `cd backend && .venv/bin/pytest -q`. Expected: PASS. The existing "every draft write takes the version lock" tests still pass; if `record_lock_calls` counts SQL, adjust only the recording, never the lock order.
- [ ] **Step 5: Review lanes, then commit** after the owner's OK:
  `git add backend/mathion/api/draft_lock.py backend/tests/test_concurrency_draft_lock.py && git rm docs/backlog/draft-lock-wait-hits-statement-timeout.md && git commit -m "fix(editor): a save behind a long publish gets a clear 409"`

### Task 4: Tests use httpx2

**Files:**
- Modify: `backend/pyproject.toml:24` (`httpx>=0.27.0` → `httpx2>=2.16`), `backend/constraints.txt:13` (`httpx==0.28.1` → `httpx2==2.16.2`)
- Modify: `backend/tests/test_requirements.py`, but only if it pins the dev list
- Delete: `docs/backlog/starlette-testclient-wants-httpx2.md`

- [ ] **Step 1: Write the failing test** in `backend/tests/test_requirements.py`: `test_testclient_uses_httpx2` asserts `"httpx2" in` the pyproject `dev` list, and that `"httpx>=..."` is not in it.
- [ ] **Step 2: Run** `cd backend && .venv/bin/pytest tests/test_requirements.py -q`. Expected: FAIL.
- [ ] **Step 3: Swap.** Edit both files. Then `cd backend && .venv/bin/pip install -c constraints.txt -e '.[dev]' && .venv/bin/pip uninstall -y httpx`. httpx2 doesn't need httpx, so if pip refuses because something else requires httpx, stop and record it in the ledger.
- [ ] **Step 4: Run** the full suite, keeping its output: `cd backend && .venv/bin/pytest -q > ../.superpowers/sdd/2026-11-29-prebeta-backlog-round/be-httpx2.log 2>&1; tail -3 ../.superpowers/sdd/2026-11-29-prebeta-backlog-round/be-httpx2.log; grep -c "starlette.testclient" ../.superpowers/sdd/2026-11-29-prebeta-backlog-round/be-httpx2.log`. Expected: the suite passes, and the count is `0`.
- [ ] **Step 5: Review lanes, then commit** after the owner's OK:
  `git add backend/pyproject.toml backend/constraints.txt backend/tests/test_requirements.py && git rm docs/backlog/starlette-testclient-wants-httpx2.md && git commit -m "chore(backend): tests use httpx2"`

### Task 5: Safari no longer saves a refused archive download

**Files:**
- Modify: `frontend/src/lib/versionArchive.ts:13-22`
- Modify: `frontend/src/pages/editor/VersionsPage.svelte:318-331`
- Test: `frontend/src/tests/versionArchive.test.ts`, `frontend/src/tests/VersionsPage.download.svelte.test.ts`
- Delete: `docs/backlog/archive-download-409-saved-as-file.md`

**Interfaces:**
- Changes: `startDownload(url: string, onRefused: (message: string) => void): void`. It uses one hidden iframe with id `archive-download`, created once and reused (`hidden` attribute, `aria-hidden="true"`, `tabindex="-1"`). It sets `frame.src = url` each time and never creates an `<a download>`.
- Produces: `export const DOWNLOAD_FAILED = 'Could not download this version'`, plus `refusalMessage(bodyText: string): string`. That returns the JSON `detail` when it's a non-empty string other than `Not authenticated`; otherwise `DOWNLOAD_FAILED`.

- [ ] **Step 1: Write the failing tests** in `versionArchive.test.ts`. Replace the old "clicks one download link" test:
  - `startDownload loads the address in one hidden frame and makes no download link`: after two calls → exactly one `iframe#archive-download` with the `hidden` attribute and `src` ending `/x`, and `document.querySelector('a[download]')` is null.
  - `a refusal in the frame calls onRefused with the server's sentence`: give the frame a same-origin document whose body text is `{"detail":"A file of this version is missing."}` at the requested URL, then dispatch `load` → `onRefused` is called once with that sentence.
  - `the frame's own about:blank load is ignored`: dispatch `load` while the document URL is `about:blank` → `onRefused` is not called.
  - `refusalMessage`: `{"detail":"x"}` → `x`; `{"detail":"Not authenticated"}`, `{"detail":[{}]}`, `not json` and an empty string all → `DOWNLOAD_FAILED`.
  - In `VersionsPage.download.svelte.test.ts`: after a passed check, `startDownload` is called with the archive URL and a function. Calling that function with `'A file of this version is missing.'` shows that toast, and the next click on the row starts a new check (the double-click guard is cleared).
- [ ] **Step 2: Run** `cd frontend && npx vitest run src/tests/versionArchive.test.ts src/tests/VersionsPage.download.svelte.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** In the frame's `load` handler, read `frame.contentDocument`. Ignore it when the document is unreadable or its `URL` doesn't end with the requested path (this covers `about:blank`). Otherwise call `onRefused(refusalMessage(doc.body?.textContent ?? ''))`. Keep the requested URL on the frame (for example `frame.dataset.want`), so a stale load from an earlier download is ignored. In `VersionsPage.svelte`, pass `(msg) => { started.delete(v.id); pushToast(msg, 'error'); }`. Run the Svelte autofixer on `VersionsPage.svelte`.
- [ ] **Step 4: Run** `cd frontend && npx vitest run 2>&1 | tail -15`, then `npx svelte-check`, then `zsh scripts/visual-refresh-gate.sh` from the repo root. Expected: vitest exits 0 with no Errors/Unhandled line, svelte-check reports 0 errors, and the gate prints ALL PASS.
- [ ] **Step 5: Browser check.** Dev servers on 127.0.0.1 only. In agent-browser (Chrome), confirm on the Versions page that an allowed download produces the `.tar.gz`. For a refusal, temporarily rename one of the version's files under `~/mathion-assets` after the check passes (or a test-only route if simpler; never commit it) → a toast and no file. Safari, owner, one step: the same refusal → no `archive.json` in Downloads and a toast; the allowed download still saves the `.tar.gz`.
- [ ] **Step 6: Review lanes, then commit** after the owner's OK:
  `git add frontend/src/lib/versionArchive.ts frontend/src/pages/editor/VersionsPage.svelte frontend/src/tests/versionArchive.test.ts frontend/src/tests/VersionsPage.download.svelte.test.ts && git rm docs/backlog/archive-download-409-saved-as-file.md && git commit -m "fix(editor): a refused archive download saves no file"`

---

After Task 5: a whole-branch review (fresh Opus + Fable, then Codex) and the owner's merge decision. The owner's release (image + CLI) comes after the merge, on request.
