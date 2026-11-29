# Pre-beta backlog round — design

Status: draft for owner approval (2026-11-29).

## Intent

The owner's rule is that the backlog must be empty before the first beta. On 2026-11-29 the owner chose five items to fix in one last code round. The browser and VoiceOver passes come after it, on the deployed server. Each fix is small and independent.

## 1. Old backups are pruned by a successful update (`update-backups-never-pruned`)

**Why:** every update adds a full backup to `/var/lib/mathion/backups` and nothing deletes them, so a small server's disk fills over time. The owner wants it handled without having to remember it.

**Approaches considered:** (a) the update keeps the newest 3; (b) a `mathion backup prune [--keep N]` command only; (c) both. **Owner chose (a):** it needs nothing from the admin. (b) leaves the chore in place, and (c) is more to build and document for no current need.

**Behaviour:**
- After a **successful** update (the success message is about to print), keep the 3 newest managed backups in the folder, counting the one this update just made, and delete the older ones.
- "Managed backup" means a file whose name matches the existing `mathion-backup-<ts>-<ver>.tar.gz` pattern (`cli/internal/archive/latest.go`). Order them the same way `SelectLatest` does: by timestamp, then by `-2`/`-3` suffix. Every other file in the folder is left alone, and so is any `--out` copy elsewhere.
- Never delete the backup this update just made. Never delete a backup that a recovery journal (breadcrumb) names.
- Nothing is pruned when the update does not succeed: a failed update, whether rolled back or left as-is by `--no-rollback`, or an exit-2 outcome. An interrupt (Ctrl-C) before pruning starts skips it, and one during pruning stops it (files already removed stay removed). A successful update prunes even when `--no-rollback` was given, because that flag only changes what a failure does. `mathion backup` and `mathion restore` never prune.
- Pruning runs while the update still holds its operation lock.
- A file that cannot be deleted is a warning line, never a failed update: the update itself already succeeded.
- The success message replaces "prune old backups manually" with what happened:
  `removed 1 old backup, kept the newest 3:` followed by one `  removed <file name>` line per file. Nothing extra prints when nothing was removed. If a deletion fails: `could not remove <name>: <reason>`.
- The count 3 is fixed; there's no flag or setting (builder's call: add one only when someone needs it).
- *Rev 5 (whole-branch review):* the update says before it starts that only the newest 3 are kept (owner's call). A same-second pair is ordered by its `-2`/`-3` counter before file times, in pruning and `restore --latest`. When newer-dated backups push this update's own backup below the newest 3, the summary says `kept the newest 3 and this update's backup`.
- *Rev 6 (Codex, whole branch):* a trailing `-<number>` counts as the collision counter only when another backup shares the name without it, so a version tag ending in a number (`beta-10`) is not read as a counter.
- Docs: `docs/self-hosting.md`, the "Disk" paragraph and the command table, says update keeps the newest 3 and that `sudo mathion backup --out <path>` keeps a copy outside the folder that is never removed. A release note goes in `docs/release-notes/`.

## 2. Safari no longer saves a refused download (`archive-download-409-saved-as-file`)

**Why:** on 2026-11-29 the owner saw Safari save the server's refusal as `archive.json` when a download link was refused. The cause is the link's `download` attribute (`frontend/src/lib/versionArchive.ts:14`). With it, Safari saves whatever body comes back.

**Approaches considered:** (a) load the archive address in a hidden same-origin iframe, without `download`; (b) fetch the archive into memory as a blob, then save it; (c) change the server's error answer. **Chosen (a)** (my call; the owner defers technical choices): a real archive still arrives as an `attachment` download, and a refusal renders invisibly inside the frame, so nothing is saved. (b) holds a whole course in browser memory, which is risky for big courses. (c) can't work, because Safari saves any body when the link carries `download`.

**Behaviour:**
- `startDownload` points one reused hidden iframe at the archive address; there is no `<a download>`.
- If the frame loads a document (a refusal), read its JSON `detail` (same origin) and show it with the existing error toast, falling back to "Could not download this version". A successful attachment download leaves the page as it is.
- Checked on 2026-11-29: no `X-Frame-Options` or `frame-ancestors` comes from the backend or the bundled HTTPS proxy, so the same-origin frame loads.
- The check-first step (`/archive/check`) and the double-click guard in `VersionsPage.svelte` stay.
- Verify in Chrome myself and in Safari with the owner: refused → no file saved and a toast; allowed → the `.tar.gz` downloads.

*Rev 4 (review):* one hidden frame per archive address, so two quick downloads don't cancel each other. Each attempt adds `?attempt=N` and navigates with `location.replace`, so refusals add no history entries. A page from an earlier attempt never answers a new one. An unreadable page, or a same-site page a redirect led to, answers with "Could not download this version". After answering, the frame goes back to a blank page. Checked in Chrome, Firefox and Safari. `docs/self-hosting.md` says an own proxy must not send `X-Frame-Options: DENY`.

## 3. A save waiting behind a long publish gets a clear answer (`draft-lock-wait-hits-statement-timeout`)

**Why:** a save that waits on the version's write lock while a publish, duplicate or copy runs for more than 30 s hits the database's `statement_timeout` and gets a raw 500.

**Chosen** (the owner approved it in the backlog walk): `lock_draft` (`backend/mathion/api/draft_lock.py`), the one helper all 24 callers use, sets a transaction-local `lock_timeout` of 20 s, below the 30 s statement limit, before taking the advisory lock. If the lock isn't granted in that time, the answer is **409** with the detail "This version is being published or copied — try again in a moment." The editor already shows a server detail through `failureText`/`displayMessage`. The lock timeout must not stay set for the rest of the transaction's statements (builder's call how: reset it after the lock, or scope it).

*Rev 2 (review):* the version settings save, Publish and asset delete took the same lock directly, so they now use `lock_draft` too (27 callers). The import dialogs' discard tells its own "kept" 409 by `error_code: "import_kept"`, so a busy 409 there reads as "could not delete, try again".

*Rev 5 (whole-branch review):* the app editor retries a failed clean-up of its uploaded file only while the version is busy or the server can't be reached; any other refusal (the file is now used, gone, or forbidden) ends the retry.

## 4. The tests use httpx2 (`starlette-testclient-wants-httpx2`)

**Owner's call:** swap the test-only `httpx` for `httpx2`, one for one; that doesn't count as a new package. Change the `dev` list in `backend/pyproject.toml` and the pin in `backend/constraints.txt`. The test client picks `httpx2` on its own, so test code doesn't change. Done when the deprecation warning no longer appears in a full backend run. The production image is unaffected.

*Rev 3 (review):* httpx2 brings its own helpers, so the swap is three pins for three: `httpx`, `httpcore`, `certifi` out; `httpx2`, `httpcore2`, `truststore` in. All are test-only.

## 5. Quieter install, tls enable and self-update (`install-output-noise`)

- `sudo mathion install` and `sudo mathion tls enable` stop printing Docker's `[+] pull` / `[+] up` progress and the `INFO [alembic…]` migration lines. Their output is captured and printed only when that step fails.
- `tls enable`'s closing text follows install's style: commands written as `sudo mathion …` without backticks, and "this server" instead of "this host". It says whether the certificate arrived, using install's existing certificate wait and wording.
- `sudo mathion self-update` prints `cli-vX → cli-vY` once. The line after the `Proceed?` answer goes when the question was asked (`cli/internal/selfupdate/run_linux.go:121`/`:155`).
- *Rev 5 (whole-branch review):* the certificate wait hands a cancelled run back to its callers as an error, so install and `tls enable` skip their normal ending then. Today only `update` catches Ctrl-C; in install and `tls enable` Ctrl-C ends the process, and HTTPS stays on. A release note says `tls enable` now waits up to 2 minutes.

## Non-goals

- No change to what a backup contains or to how update rolls back.
- No new runtime packages.
- The `worth: no` backlog items stay as records.

## Constraints

- Owner rules: tests first; Opus + Fable review until clean, then Codex; owner OK before each commit; no push; branch from main.
- Each fix deletes its backlog file in the commit that lands it.
- A new CLI release and image follow after the merge, when the owner asks.

## Left to the builder

The exact Go function layout for pruning, how the frame-load detection is wired, the test shapes, and wording beyond the sentences fixed above.
