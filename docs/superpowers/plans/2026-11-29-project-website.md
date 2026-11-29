# Project Website Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A six-page static project site in `site/`, illustrated with real screenshots of a made-up Applied statistics course, published to `gh-pages` by a script the owner reviews and pushes.

**Architecture:** A seed script fills a separate local database (`mathion_site`) with a made-up course, people and progress. A capture script runs the app against it on 127.0.0.1 and saves every picture listed in `site/shots.json` with agent-browser. Hand-written HTML pages share one stylesheet and one small gallery script; node's built-in test runner checks the pages, the shot list and the gallery logic; a publish script commits `site/` on top of `origin/gh-pages` into a local branch.

**Tech Stack:** HTML, CSS, plain JavaScript (ES modules), Python 3 stdlib + the backend's own models (seed), node's built-in `node --test` (v26), agent-browser (already installed), git plumbing.

**Spec:** `docs/superpowers/specs/2026-11-29-project-website-design.md`

## Global Constraints

- Tone: plain, factual text for teachers and scientists; headings name the thing; no slogans, taglines or sales phrases.
- No new dependencies (no npm/pip/Go packages); agent-browser is used only by the capture script.
- Servers bind 127.0.0.1 only; native PostgreSQL at 127.0.0.1; never Docker's db on the laptop; never `run-debug.sh`.
- The seed and capture touch only the database `mathion_site` and an asset folder in the plan workspace, never the dev database.
- Never read or use `.superpowers/sdd/2026-11-17-olx-import/` or `…/2026-11-18-olx-import/`; no real person's data on the site. All made-up accounts end `@example.org`.
- Colours: page `#FFFFFF`, ground `#F2F3F6`, text `#16181D`, name/ink `#3A3F48`, secondary `#5A616E`, borders `#E3E5EA`, steel blue `#3F5C77`, soft blue `#EAEFF4`, gold `#E8A317`. Fonts: IBM Plex Sans/Mono and STIX Two Math woff2 copied from `frontend/src/styles/fonts/`; no font CDN; light theme only.
- Pages: `index.html` (Home), `authoring.html`, `teaching.html`, `learning.html` (Taking a course), `running.html` (Running a server), `developing.html`. Nav labels: Authoring · Teaching · Taking a course · Running a server · Developing; "GitHub ↗" → https://github.com/svkucheryavski/mathion.
- Footer: "Mathion is open source (Apache License 2.0). Source code and bug reports: GitHub."
- Layout reference: `docs/design/website/home-mockup.html`, `docs/design/website/authoring-mockup.html`.
- Students see one mini-project deadline; the Taking a course page never mentions a second or "hard" deadline.
- Install command, "read it, then run it" commands, fingerprint and the `sed … | gpg --show-keys` check are copied exactly from `index.html` on `origin/gh-pages` (`110805ef`).
- Video item: https://youtu.be/f6bx7KPz0oU.
- Works at 400 px wide with no horizontal scroll.
- Process: owner's OK before each commit; Opus + Fable per task until clean, Codex after convergence; the owner pushes `gh-pages`.

## Review Focus

1. Seed pointed at the wrong database (dev or test) → it refuses and changes nothing. Test in Task 1.
2. A shot of anyone but a made-up `@example.org` account → the shot list check fails (Task 2); a dev server already on port 8000/5173 → capture refuses to start instead of photographing dev data (Task 2, Step 4 checks it once by hand).
3. The install/key text drifting from the live page → the exact-strings check fails. Test in Task 3.
4. ← → pressed while typing in a field, or at the first/last picture → no hijacked typing; the gallery wraps. Test in Task 3.
5. A page linking to a missing picture, page or anchor (`#install`, `#verify`) → the site check fails. Test in Task 3, extended by each page task.

---

### Task 1: The made-up course (seed)

**Files:**
- Create: `backend/scripts/seed_site_demo.py`
- Test: `backend/tests/test_seed_site_demo.py`
- Also commit: the spec, this plan, `docs/design/website/*.html`

**Interfaces:**
- Produces: `SITE_DB_NAME = "mathion_site"`; `require_site_database(url: str) -> None` (raises `SystemExit` unless the URL's database name is `mathion_site`); `seed(db: Session, asset_root: Path, apps_dir: Path) -> SiteDemo` where `SiteDemo` is a dataclass with `course_slug: str`, `admin_email: str`, `teacher_emails: list[str]`, `student_emails: list[str]`, `superuser_email: str`, `run_id: int`; `main()` reads `MATHION_DATABASE_URL`, `MATHION_ASSET_PATH`, and `--apps <dir>` (default `../graasta-mathion/apps`), calls `require_site_database`, then `seed`, and prints the emails.
- Content: course slug `applied-statistics`, title "Applied statistics"; version 1 archived, version 2 published; 3 blocks × 2–3 sequences; every item type; equations; video https://youtu.be/f6bx7KPz0oU; 2–3 Graasta apps (`asta-b101.js` and two more from `apps_dir`) stored as version assets; 1 course admin, 3 teachers, 12 students, 1 superuser, all made-up names `@example.org`; run "Spring 2027" with groups on, two groups, a mini-project per block, students at different stages (item states, quiz attempts), reports submitted, one evaluated with feedback; site settings and setup marked done with made-up mail values; branding left default.

- [ ] **Step 1: Write the failing tests** in `test_seed_site_demo.py` (use the `db` and `asset_tmpdir` fixtures; `apps_dir` is a tmp dir holding three tiny `.js` files):
  - `test_refuses_any_database_but_mathion_site`: `require_site_database("postgresql+psycopg://u:p@127.0.0.1:5432/mathion")` raises `SystemExit`; same for `.../mathion_test`; `.../mathion_site` returns `None`.
  - `test_seed_builds_the_course`: after `seed(...)`: 2 versions (states archived, published), 3 blocks, item kinds ⊇ {page, video, quiz, app}, the video item's URL is the spec's, every app item's asset file exists under `asset_root`.
  - `test_seed_people_are_made_up`: 3 teachers, 12 students, 1 superuser; every seeded user's email ends `@example.org`.
  - `test_seed_run_has_groups_and_progress`: the run has `groups_enabled`, 2 groups, one mini-project per block, ≥1 submission, ≥1 evaluation with feedback, students' covered-item counts are not all equal.
  - `test_seed_twice_gives_the_same_result`: running `seed` twice leaves the same counts of courses, users, runs and assets.
- [ ] **Step 2: Run** `cd backend && .venv/bin/pytest -q tests/test_seed_site_demo.py`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** `seed_site_demo.py` following `scripts/seed_demo.py` and `scripts/seed_teaching_smoke.py`; store files the way the upload endpoints do (read `mathion/assets.py` and the asset API) so the app serves them; mini-project PDFs come from a small stdlib `make_pdf(text: str) -> bytes`.
- [ ] **Step 4: Run** the Step 2 command, then the full backend suite `cd backend && .venv/bin/pytest -q`. Expected: PASS.
- [ ] **Step 5: Run it for real:** create the database once (`createdb -h 127.0.0.1 mathion_site`), migrate (`MATHION_DATABASE_URL=…/mathion_site .venv/bin/alembic upgrade head`), then `PYTHONPATH=. MATHION_DATABASE_URL=…/mathion_site MATHION_ASSET_PATH=<workspace>/site-assets .venv/bin/python scripts/seed_site_demo.py`. Expected: it prints the made-up emails; signing in as a student on a local run shows the course.
- [ ] **Step 6: Reviews, owner's OK, commit:** `git add backend/scripts/seed_site_demo.py backend/tests/test_seed_site_demo.py docs/superpowers/specs/2026-11-29-project-website-design.md docs/superpowers/plans/2026-11-29-project-website.md docs/design/website && git commit -m "feat(site): a made-up Applied statistics course for screenshots"`

### Task 2: Shot list and capture

**Files:**
- Create: `site/shots.json`, `site/tools/capture.py`, `site/img/` (the pictures), `site/tests/shots.test.mjs`, `site/README.md` (how to seed, capture, check and publish)

**Interfaces:**
- Consumes: Task 1's `SiteDemo` emails (by convention, listed in `shots.json`), `seed_site_demo.py`.
- Produces: `site/shots.json` = `{"shots": [{"file": "home-course.png", "as": "<email>", "path": "/courses/applied-statistics", "width": 1280, "height": 800, "element": null, "online": false, "caption": "…"}]}`; `element` is a CSS selector for zoomed-in pictures; `online: true` only for the video shot. Pictures land in `site/img/<file>`.
- `capture.py` (stdlib, `python3 -I`): `--only <file>` retakes one shot. It first stops with a clear message if port 8000 or 5173 is already in use (Vite's proxy is fixed to 8000, so a running dev server would otherwise be photographed with dev data); then it starts uvicorn (127.0.0.1:8000, `MATHION_DEBUG=1`, the site DB and asset folder) and Vite (127.0.0.1:5173, `--strictPort`), signs in per account by reading the PIN from the backend log (never printed), sets the viewport at device scale 2, waits for the page to settle, saves the picture, and stops both servers at the end, also on error. The video shot waits for the player and retries once if a consent or sign-in overlay is present.

- [ ] **Step 1: Write the failing test** `shots.test.mjs` (node:test, fs only):
  - every shot has the keys above, `file` is unique and ends `.png`, `width` is 1280 or 400;
  - every `as` ends `@example.org`; every `path` starts `/`;
  - exactly one shot has `online: true`, and it is the video item's page;
  - every `file` exists in `site/img/`, and `site/img/` holds no file outside the list;
  - the total size of `site/img/` is under 8 MB.
- [ ] **Step 2: Run** `node --test site/tests/`. Expected: FAIL (no shots.json).
- [ ] **Step 3: Write** `shots.json` (the spec's gallery 6, feature zooms, and the pictures each page section needs, about 35–45) and `capture.py`.
- [ ] **Step 4: Run** `python3 -I site/tools/capture.py` once with a throwaway listener on 127.0.0.1:8000 (expect a refusal and no pictures written), then for real, then `node --test site/tests/`. Expected: all pictures saved, PASS. Look at every picture; retake any that is wrong.
- [ ] **Step 5: Reviews, owner's OK, commit:** `git add site/shots.json site/tools site/img site/tests/shots.test.mjs site/README.md && git commit -m "feat(site): shot list and capture script"`

### Task 3: Shared look, gallery and Home

**Files:**
- Create: `site/assets/site.css`, `site/assets/gallery.js`, `site/assets/fonts/*.woff2` (+ OFL texts), `site/assets/logo.svg`, `site/index.html`, `site/tests/gallery.test.mjs`, `site/tests/pages.test.mjs`

**Interfaces:**
- Produces: `gallery.js` exports `step(index: number, delta: number, count: number) -> number` (wraps both ways) and `shouldHandleKey(event: {key: string, target: {tagName?: string, isContentEditable?: boolean}}) -> boolean` (true only for ArrowLeft/ArrowRight outside INPUT, TEXTAREA, SELECT and editable elements), and `initGallery(root: HTMLElement) -> void` wiring dots, side arrows, keys and the caption; no autoplay; transitions off under `prefers-reduced-motion`.
- Produces: the page skeleton every later page copies: top bar (logo + name, five links with the current one marked, GitHub), footer, and for long pages the side contents list (`<nav class="toc">`) that moves above the text below 800 px.
- `pages.test.mjs` exports nothing; it checks every `site/*.html` and later tasks only add pages.

- [ ] **Step 1: Write the failing tests:**
  - `gallery.test.mjs`: `step(0,-1,6) === 5`, `step(5,1,6) === 0`, `step(2,1,6) === 3`; `shouldHandleKey({key:'ArrowRight', target:{tagName:'DIV'}}) === true`; false for `{key:'ArrowRight', target:{tagName:'INPUT'}}`, `{key:'ArrowLeft', target:{tagName:'TEXTAREA'}}`, `{key:'ArrowLeft', target:{isContentEditable:true}}`, `{key:'Enter', target:{tagName:'DIV'}}`.
  - `pages.test.mjs`, for each `site/*.html`: has a `<title>` and `lang="en"`; nav has the five page links and GitHub; every local `href`/`src` exists (with `#anchor` present as an `id` in the target page); every `img` has non-empty `alt`; no `http:` links; no URL from a font CDN; footer text exact. For `index.html`: contains the strings `curl -fsSL https://raw.githubusercontent.com/svkucheryavski/mathion/main/deploy/install.sh | sudo sh`, the `-o install.sh` variant, `sed -n '/BEGIN PGP PUBLIC KEY BLOCK/,/END PGP PUBLIC KEY BLOCK/p' install.sh | gpg --show-keys`, and the full primary fingerprint as it appears on the live page; has `id="install"` and `id="verify"`.
- [ ] **Step 2: Run** `node --test site/tests/`. Expected: FAIL.
- [ ] **Step 3: Implement** the stylesheet, gallery and Home from the mockup and the spec's Home section; fill the exact strings from `git show origin/gh-pages:index.html` (check the hash is `110805ef`); first-draft text in the plain tone; "Why I made Mathion" holds a visible placeholder for the owner's text.
- [ ] **Step 4: Run** `node --test site/tests/`. Expected: PASS. Open `site/index.html` from a 127.0.0.1 static server (`python3 -m http.server --bind 127.0.0.1 8090 -d site`) in agent-browser at 1280 and 400 px: no horizontal scroll, gallery switches by dots, arrows and keys.
- [ ] **Step 5: Reviews, owner's OK, commit:** `git add site/assets site/index.html site/tests && git commit -m "feat(site): shared look, gallery and Home"`

### Task 4: Authoring page and the AI-assistant file for apps

**Files:**
- Create: `site/authoring.html`, `site/files/mathion-interactive-apps.md`, `site/tests/app-file.test.mjs`
- Modify: `docs/interactive-apps.md` (one line linking to the site file)

**Interfaces:**
- Consumes: Task 3's skeleton and `pages.test.mjs`; Task 2's pictures.
- Produces: `files/mathion-interactive-apps.md` with sections: what an app is and where it runs; the six rules (one file, `#app-root`, fill it, 16:9, no network, background); the narrow-screen note; a complete small example app; how to describe the app you want; a checklist the assistant runs before answering.

- [ ] **Step 1: Write the failing test** `app-file.test.mjs`: the file exists; contains `#app-root`, `16:9`, `fetch`, and each of the six rule headings; its example is one fenced `js` block that has no `fetch(`, `import ` or `http`; `authoring.html` links to it with the `download` attribute.
- [ ] **Step 2: Run** `node --test site/tests/`. Expected: FAIL.
- [ ] **Step 3: Write** the file and the page (spec's nine Authoring sections; every sentence checked against the running app on the site database).
- [ ] **Step 4: Verify the file works:** give a fresh subagent only the file and the description "a slider for the sample size n and a histogram of 1000 sample means from a uniform distribution". Upload the app it writes to an app item in the site course and open it at 1280 px: it fills the frame with no console errors. Record the result in the ledger.
- [ ] **Step 5: Run** `node --test site/tests/`. Expected: PASS.
- [ ] **Step 6: Reviews, owner's OK, commit:** `git add site/authoring.html site/files site/tests/app-file.test.mjs docs/interactive-apps.md && git commit -m "feat(site): Authoring page and the app file for AI assistants"`

### Task 5: Teaching and Taking a course

**Files:**
- Create: `site/teaching.html`, `site/learning.html`
- Modify: `site/tests/pages.test.mjs`

- [ ] **Step 1: Write the failing test** additions: both pages exist and pass the shared checks; `learning.html` contains no `hard deadline` (any case) and no `grace`.
- [ ] **Step 2: Run** `node --test site/tests/`. Expected: FAIL.
- [ ] **Step 3: Write** both pages from the spec's sections; who does what (course admin or teacher) as the app does it, checked in the running app; phone-width pictures on `learning.html`.
- [ ] **Step 4: Run** `node --test site/tests/`. Expected: PASS; both pages at 1280 and 400 px without horizontal scroll.
- [ ] **Step 5: Reviews, owner's OK, commit:** `git add site/teaching.html site/learning.html site/tests/pages.test.mjs && git commit -m "feat(site): Teaching and Taking a course pages"`

### Task 6: Running a server and Developing

**Files:**
- Create: `site/running.html`, `site/developing.html`
- Modify: `site/tests/pages.test.mjs`

- [ ] **Step 1: Write the failing test** additions: both pages pass the shared checks; `running.html` links to `index.html#install`, `index.html#verify` and `docs/self-hosting.md` on GitHub; `developing.html` names every runtime package in `backend/pyproject.toml` `dependencies`, every `frontend/package.json` dependency and every direct `require` in `cli/go.mod` (read and parsed by the test), each inside a link; it contains "Apache License 2.0" and a link to GitHub Issues.
- [ ] **Step 2: Run** `node --test site/tests/`. Expected: FAIL.
- [ ] **Step 3: Write** both pages from the spec's sections (Running a server: install link, HTTPS, first sign-in and Set up, the panel, backups/updates/restore, links to `docs/self-hosting.md`; Developing: stack, acknowledgements, forking, feedback without pull requests, said kindly).
- [ ] **Step 4: Run** `node --test site/tests/`. Expected: PASS; both pages at 1280 and 400 px.
- [ ] **Step 5: Reviews, owner's OK, commit:** `git add site/running.html site/developing.html site/tests/pages.test.mjs && git commit -m "feat(site): Running a server and Developing pages"`

### Task 7: Publish script

**Files:**
- Create: `site/tools/publish.sh`, `site/tests/publish.test.sh`

**Interfaces:**
- Produces: `site/tools/publish.sh [--base <ref>] [--branch <name>]` (defaults `origin/gh-pages`, `gh-pages-site`): runs `node --test site/tests/` and stops on failure; builds a tree of `site/` without `tests/`, `tools/`, `shots.json` and `README.md`, keeps `.nojekyll`; commits it on top of `<base>` with git plumbing (`GIT_INDEX_FILE`, `write-tree`, `commit-tree`) into local branch `<branch>`, never touching the working tree or the current branch; prints the commit and the command for the owner to push. It never pushes.

- [ ] **Step 1: Write the failing test** `publish.test.sh` (run with `sh`): makes a throwaway repo in a scratch folder under the plan workspace with a fake base branch holding `index.html` and `.nojekyll`; runs the script with `--base` and `--branch`; asserts the branch's tree has `index.html`, `authoring.html`, `assets/site.css`, `.nojekyll`, no `tests/` or `tools/`; the parent is the base commit; the current branch and working tree are unchanged; no remote was contacted (`git log` of remotes unchanged).
- [ ] **Step 2: Run** `sh site/tests/publish.test.sh`. Expected: FAIL.
- [ ] **Step 3: Implement** `publish.sh`.
- [ ] **Step 4: Run** `sh site/tests/publish.test.sh` and `node --test site/tests/`. Expected: PASS. Then run it for real: it creates `gh-pages-site` locally; serve that tree on 127.0.0.1 and spot-check it.
- [ ] **Step 5: Reviews, owner's OK, commit:** `git add site/tools/publish.sh site/tests/publish.test.sh && git commit -m "feat(site): publish script for gh-pages"`

### After the tasks

Whole-branch review (fresh Opus + Fable, then Codex); browser pass of all six pages in Chrome (Claude, 1280 and 400 px, keys and links) and Safari (owner, one step at a time); the owner rewrites the text and the "Why I made Mathion" section; merge decision; the owner pushes `gh-pages-site` to `gh-pages`.
