# Project website — design

Status: draft for owner approval (2026-11-29).

## Intent

The project site (https://svkucheryavski.github.io/mathion/) is one page today: install steps and the release-key check. The owner wants a site that shows what Mathion is and how to use it, so people can decide to try it and then find their way around.

**Who reads it:** teachers who want to try Mathion in their own courses, and owners of small or mid-size companies who want to host courses. Also teachers' students, sent to the "Taking a course" page.

**Tone (owner's rule):** not a commercial site. Readers are teachers and scientists. Plain, factual text: headings name the thing, sentences say what the software does. No slogans, taglines or sales phrases.

## Goals

- Six static pages: **Home**, **Authoring**, **Teaching**, **Taking a course**, **Running a server**, **Developing** (the sixth added by the owner after the builder check).
- Every picture is a real screenshot of the app, showing a made-up course with made-up people. No private data on any picture.
- A downloadable Markdown file that an author gives to an AI assistant, together with a description of the app they want, to get an interactive app that follows Mathion's rules.
- Screenshots can be retaken with scripts whenever the app's look changes.

## Non-goals

- No blog, news, search, sign-up, analytics, cookies or contact form.
- No dark theme (the owner prefers a light one).
- No translations: English only.
- No change to the app itself, except where writing the pages finds a real bug; that goes to the backlog or its own fix.

## Anti-goals

- Marketing language anywhere.
- A screenshot or text that describes something the app does not do (every sentence is checked against the running app).
- Breaking the release-key check that `docs/self-hosting.md` and the installer's users rely on.

## Approaches

- **(A) Hand-written HTML pages.** Chosen by the owner. A `site/` folder on main with six HTML pages, one stylesheet and a small script for the gallery; a script publishes it to the `gh-pages` branch. Nothing new to install.
- (B) A site generator (Hugo, Astro…). Rejected: a new tool to install and maintain for six pages, against the no-new-dependencies rule.
- (C) Pages in Markdown built with Mathion's own Markdown/LaTeX renderer. Rejected: a build step tied to the backend for few equations; pictures of the app's equations do the job.

## Look (owner's decisions from the mockups)

The layout reference is `docs/design/website/home-mockup.html` and `docs/design/website/authoring-mockup.html`, the last mockups the owner approved (their text is placeholder; the Teaching, Taking a course and Developing pages follow the Authoring layout).

- Light theme in Mathion's colours: page white, ground `#F2F3F6`, text `#16181D`, secondary text `#5A616E`, steel blue `#3F5C77`, gold `#E8A317`, borders `#E3E5EA` (`frontend/src/styles/theme-default.css`). IBM Plex Sans and Mono, self-hosted (the woff2 files in `frontend/src/styles/fonts/`, OFL); no font CDN.
- Top bar on every page: the Mathion logo (46 px mark, as in `favicon.svg`) and the name in dark grey `#3A3F48`; links to the five other pages, the current one marked; a "GitHub ↗" link on the right. The owner will rework the logo later; use the current one.
- Footer: "Mathion is open source (Apache License 2.0). Source code and bug reports: GitHub."
- Works at phone width (400 px) without horizontal scrolling: the top-bar links wrap or fold, the side contents list moves above the text, the gallery and pictures scale down.

## Pages

### Home (`index.html`)

1. **Opening paragraph**, centred, no headline above it: Mathion is free and open source, runs on your own Linux server, and what a course consists of. No install command here (owner, 2026-11-30): it lives on Running a server.
2. **Gallery**: one wide screenshot at a time in a frame, a one-line caption under it, dots to switch, side arrows, and the ← → keys while the gallery has focus or the page is not in a text field. About 6 screenshots: a student's course page, a page with equations and a video, a quiz after checking, an interactive app in a lesson, the course editor, a run's progress. No autoplay.
3. **Features**: rows of a small zoomed-in picture (one element of a screen, not the whole page) and a short text, picture side alternating. At least: pages in Markdown with equations, quizzes, interactive apps, runs and progress; the builder may add mini-projects (the owner later removed the phone view, 2026-12-02).
4. **Why I made Mathion**: the owner's own text, first person: ten years with Open edX and other platforms in online courses, flipped classrooms and blended learning; what to keep, what was too heavy to install and run.
5. **Installation**: a short section (owner, 2026-11-30): what a server needs, and a link to Running a server for the install command, the "read it, then run it" variant and the release-key check. It keeps the anchor `#install`; the `#verify` line was removed by the owner (2026-12-02), since Running a server has the key check.

### Authoring (`authoring.html`)

One long page with a contents list on the left that stays in view while scrolling (the mockup's layout). For course admins. Sections:

1. How a course is built: definitions of course, version, block, sequence, item, and a nested picture of an example course.
2. Versions: draft → published → archived; what can change after publishing; making a new version; live preview.
3. Blocks and sequences.
4. Items: page, video, quiz, interactive app, one line each.
5. Writing pages: a "you write / students see" table for Markdown, links to files, and equations.
6. Quizzes: the four kinds of question.
7. Interactive apps: the rules in short, and the download box for the AI-assistant file (below).
8. Files of a version.
9. Moving courses: downloading and uploading a version archive; importing a course from Open edX.

### Teaching (`teaching.html`)

Same layout. For teachers. What a run is; creating a run; a run with and without groups; adding teachers and students; following progress; mini-projects: setting them up, deadlines, checking reports and giving feedback. Who can do each step (course admin or teacher) is stated as the app does it.

### Taking a course (`learning.html`)

Same layout. For students. Signing in with the code sent by email; the course page and progress; items and when they count as covered; quizzes; interactive apps need a larger screen than a phone; mini-projects in a group: downloading the assignment, uploading the report, reading the feedback, resubmitting. All its screenshots show the laptop layout (owner, 2026-11-30); the text says most of a course also works on a phone, without featuring it.

Students see **one** mini-project deadline. The page never mentions a second or "hard" deadline (owner's rule).

### Running a server (`running.html`)

Same layout. For the people who install and run a site, such as a company owner or a school's IT person. Install; HTTPS; the first sign-in and the Set up steps; the superuser panel: users, courses and their admins, settings (email is required), branding; backups, updates and restore; where to read more (`docs/self-hosting.md` on GitHub, linked for every detail the page leaves out). The Installing section holds the install command, the "read it, then run it" variant and the release-key check, carried over **exactly** from the live page, `index.html` on `origin/gh-pages` (`110805ef`): command, fingerprint, the `sed … | gpg --show-keys` line and the "if it prints a different fingerprint, stop" warning. The key check has the stable anchor `#verify`; `docs/self-hosting.md` names `running.html#verify` as where the fingerprint is published (owner moved these from Home, 2026-11-30). Screenshots of the panel come from the made-up site, so the seed also sets up a superuser and site settings (no real mail server: the email settings screenshot shows made-up values).

### Developing (`developing.html`)

- How Mathion is built: Python backend (FastAPI) with PostgreSQL, Svelte frontend, a Go command-line tool for installing and running a server, Docker images, the bundled reproxy for HTTPS.
- **Acknowledgements**: each library with a link to its website. Backend: FastAPI, Starlette, Uvicorn, SQLAlchemy, Alembic, Pydantic, pydantic-settings, psycopg, markdown-it-py, mdit-py-plugins, nh3, python-multipart; PostgreSQL. Frontend: Svelte, Vite, TypeScript. Tests: pytest, Vitest, jsdom. CLI: Go, cobra, ProtonMail go-crypto, golang.org/x/mod and x/sys, yaml.v3. Server: Docker, reproxy. Fonts: IBM Plex, STIX Two Math. The list is taken from `backend/pyproject.toml`, `frontend/package.json` and `cli/go.mod` when the page is written.
- **Forking**: the license (Apache 2.0), where to start (`DEVELOPER.md`), what a fork must change to run its own releases (image registry, release signing key, install script URL).
- **Feedback**: feedback and bug reports are welcome on GitHub Issues. Pull requests are not accepted: Mathion is an opinionated project, and the simplest way to add something significant is to fork it and make your own version. Said kindly and plainly.

## The AI-assistant file for interactive apps

- A Markdown file, downloadable from the Authoring page (`files/mathion-interactive-apps.md`). Its source lives in the repo next to `docs/interactive-apps.md`, which keeps the short rules for people and links to it.
- Contents: what an app is and where it runs; the six rules from `docs/interactive-apps.md` (one file, mount into `#app-root`, fill it, 16:9, no network, background); the narrow-screen behaviour; one complete small example app; how the author should describe the app they want; a checklist the assistant runs before answering.
- Verified: an app written only from this file, by a fresh assistant given a short description, runs in Mathion's app item without changes. That check is part of the work.

## The made-up course

- **Subject:** Applied statistics (owner's choice), 3 blocks, a few sequences each, every item type (the video item uses the owner's own lecture video https://youtu.be/f6bx7KPz0oU), real equations, 2–3 of the owner's Graasta apps from `graasta-mathion/apps/` (e.g. `asta-b101.js`), built with `graasta-mathion/build.sh` as today.
- **People:** 3 teachers and 12 students, with clearly made-up names and `@example.org` emails; one course admin. One published version (and an older archived one, so the versions page has history); one run with two mini-project groups; students at different stages, a few quiz attempts, mini-project reports submitted, one with feedback.
- **Where:** a separate local database on the native PostgreSQL at 127.0.0.1 (never the dev database, never Docker), migrated with Alembic, and its own asset folder in the git-ignored workspace. A seed script in `backend/scripts/` (like `seed_demo.py`) creates everything and can be rerun from scratch.

## Screenshots

- A capture script starts the backend and Vite on 127.0.0.1 against that database, signs in as the right person, opens each screen with agent-browser at fixed sizes (1280 px wide for laptop views, 400 px for phone views, sharp at 2× pixel density), waits for the page to settle, and saves it. Zoomed-in pictures are screenshots of a single element.
- One list in the script names every picture: file name, who is signed in, address, size, and element for zoomed-in ones. The pages reference only files from that list.
- The video shot is the only one that needs the internet (the player loads from YouTube/Vimeo); the script waits for the player and retakes the shot if a consent or sign-in overlay covers it.
- Pictures are compressed to keep the whole site small (builder's call on format, within what the machine can do without new tools).

## Constraints

- No new dependencies in the repo. agent-browser is already installed on the owner's Mac and is used only by the capture script.
- Never open the Mac to the network: servers bind 127.0.0.1. No Docker database on the laptop.
- Never put the owner's private course (`.superpowers/sdd/2026-11-17-olx-import/`, `…-11-18-…`) or any real person's data on the site.
- Publishing to `gh-pages`: a script prepares the branch locally on top of `origin/gh-pages`; the owner reviews and pushes. Nothing is pushed by Claude.
- Process: plan, tests where code exists (seed and capture scripts, the gallery script), Opus + Fable reviews, then Codex; the owner's OK before each commit; a browser pass of the finished pages in Chrome (Claude) and Safari (owner).
- Work happens on a new branch from main, after the current branch is merged or set aside.

## Left to the builder

The file layout inside `site/`, the stylesheet and script structure, the publish script, the exact screenshot list and captions (within the page sections above), image format and sizes, and the first draft of all text, which the owner rewrites. The "Why I made Mathion" text is the owner's; the builder leaves a marked placeholder.
