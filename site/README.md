# The project website

Plain HTML pages, one stylesheet and one small gallery script, published to the
`gh-pages` branch. The pictures in `img/` are screenshots of a made-up course,
taken by a script; never edit them by hand.

## Folder

- `*.html`, `assets/`, `img/`, `files/`: the site itself.
- `shots.json`: every picture: file, who is signed in, address, size, and the
  element for zoomed-in pictures. Pages use only pictures from this list.
- `tools/capture.py`: takes the pictures. `tools/publish.sh`: builds the
  `gh-pages` commit.
- `tests/`: checks for the pages, the shot list and the publish script.
- `.work/`: scratch folder for the capture script and the publish test
  (git-ignored).

## Take the pictures

Needs a native PostgreSQL on 127.0.0.1:5432 with the `mathion` role (as for
development), where your own user may create databases owned by `mathion`
(capture runs `dropdb` and `createdb` as you); `backend/.venv`;
`frontend/node_modules`; agent-browser; and a folder with the built Graasta
apps `asta-b101.js`, `asta-b102.js` and `asta-b204.js`.

1. Stop the dev servers. Capture refuses to start while port 8000 or 5173 is in
   use, because Vite's proxy always talks to port 8000.
2. Run from the repo root:

       python3 -I site/tools/capture.py --apps <folder with the apps>

   It drops and rebuilds the `mathion_site` database (never any other), seeds
   it with `backend/scripts/seed_site_demo.py`, starts the backend and Vite on
   127.0.0.1, signs in as each made-up person, saves every picture to `img/`
   and stops both servers. The video picture needs the internet (the player
   loads from YouTube).
3. Retake some pictures: add `--only <file> …`, for example
   `--only gallery-video.png`.
4. Look at every picture you retook.

A picture that cannot be taken does not stop the run; the run lists the
failures at the end. When an element is missing, a full-page picture of what
the browser saw is saved as `.work/failed-<file>`. A video picture still
covered by YouTube's consent or sign-in box, or with no player (offline),
counts as failed and keeps the old picture. `.work/backend.log` holds sign-in
PINs for the made-up site; it stays out of git and out of the published site.

## Check

    node --test site/tests/
    sh site/tests/publish.test.sh

The first checks every page, the shot list against `img/` (nothing missing,
nothing extra, under 8 MB together) and the gallery logic. The second runs the
publish script in a throwaway repo, built from the current files (stage a
deleted file before running it).

## Publish

    git fetch origin
    sh site/tools/publish.sh

It publishes the last commit, not the working tree, so commit first: it stops
while files it publishes or its checks read have uncommitted changes (changes
to this file and `.gitignore` are fine), and while Home still has a
placeholder (remove its `.placeholder` style with it). It runs
`node --test site/tests/` and stops if a check fails. Then it commits `site/`
without `tests/`, `tools/`, `shots.json`, `.gitignore`, `.work/` and this file
on top of `origin/gh-pages` into the local branch `gh-pages-site`. The new
commit replaces everything else on gh-pages, except `.nojekyll` and `CNAME`: it
keeps those from gh-pages unless `site/` has its own, and adds an empty
`.nojekyll` when there is none. A second run moves `gh-pages-site` and names
its old commit; when nothing changed, it makes no commit.

It never pushes; it prints how to push. `--base <ref>` and `--branch <name>`
change the two branches.
