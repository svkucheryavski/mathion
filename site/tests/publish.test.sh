#!/bin/sh
# Checks site/tools/publish.sh in a throwaway repo. Run: sh site/tests/publish.test.sh
set -eu

ROOT=$(git rev-parse --show-toplevel)
SCRIPT="$ROOT/site/tools/publish.sh"
# Scratch goes in the git-ignored site/.work.
mkdir -p "$ROOT/site/.work"
SCRATCH=$(mktemp -d "$ROOT/site/.work/publish-test.XXXXXX")
trap 'cd "$ROOT"; rm -rf "$SCRATCH"' EXIT
trap 'exit 130' INT TERM HUP
fails=0

fail() { echo "FAIL: $*"; fails=$((fails + 1)); }
ok() { echo "ok: $*"; }
check() { if eval "$2"; then ok "$1"; else fail "$1"; fi; }

# A fresh repo with the committed site and the files its tests read, and a
# remote whose gh-pages holds index.html, a page the site no longer has, .nojekyll and CNAME.
setup() {
  cd "$ROOT"
  rm -rf "${SCRATCH:?}"/*
  mkdir -p "$SCRATCH/remote.git" "$SCRATCH/seed" "$SCRATCH/repo"
  git init -q --bare "$SCRATCH/remote.git"
  (
    cd "$SCRATCH/seed"
    git init -q -b gh-pages
    git config commit.gpgsign false
    echo '<p>old</p>' > index.html
    echo '<p>gone</p>' > old-page.html
    : > .nojekyll
    echo learn.example.org > CNAME
    git add -A
    git -c user.name=t -c user.email=t@example.org commit -q -m base
    git push -q "$SCRATCH/remote.git" gh-pages
    git checkout -q --orphan plain
    git rm -q --cached .nojekyll CNAME
    rm .nojekyll CNAME
    git -c user.name=t -c user.email=t@example.org commit -q -m plain
    git push -q "$SCRATCH/remote.git" plain
  )
  # The working tree's files (tracked or new, not ignored), so the test sees what is about to be committed.
  git ls-files -z -co --exclude-standard -- site backend/pyproject.toml frontend/package.json cli/go.mod deploy/install.sh docs/self-hosting.md README.md .gitignore |
    tar --null -T - -cf - | tar -x -C "$SCRATCH/repo"
  (
    cd "$SCRATCH/repo"
    # Root files that share names with left-out site files.
    mkdir -p tests tools
    echo root > tests/x.txt
    echo root > tools/x.txt
    git init -q -b main
    git config user.name t
    git config user.email t@example.org
    git config commit.gpgsign false
    git add -A
    git commit -q -m site
    git remote add origin "$SCRATCH/remote.git"
    git fetch -q origin
    # Any later contact with the remote now fails.
    git remote set-url origin "$SCRATCH/no-such-remote"
    mkdir -p site/.work
    echo 'PIN 123456' > site/.work/backend.log
  )
  cd "$SCRATCH/repo"
}

publish() { sh "$SCRIPT" "$@" > "$SCRATCH/out.txt" 2>&1; }
said() { grep -Fq "$1" "$SCRATCH/out.txt"; }
no_index_left() { [ -z "$(ls .git/publish-index.* 2> /dev/null)" ]; }
has() { git ls-tree -r --name-only "$1" | grep -Fqx "$2"; }

# 1. A normal run.
setup
before_remote=$(git -C "$SCRATCH/remote.git" show-ref)
before_tracking=$(git for-each-ref refs/remotes)
before_head=$(git rev-parse HEAD)
base=$(git rev-parse origin/gh-pages)
if publish --base origin/gh-pages --branch site-test; then ok "script ran"; else fail "script failed: $(tail -5 "$SCRATCH/out.txt")"; fi
for f in index.html authoring.html developing.html assets/site.css img/gallery-quiz.png files/mathion-interactive-apps.md .nojekyll CNAME; do
  check "has $f" "has site-test '$f'"
done
files=$(git ls-tree -r --name-only site-test 2> /dev/null || true)
for p in '^tests/' '^tools/' '^shots\.json$' '^README\.md$' '^\.gitignore$' '^\.work/' '^site/'; do
  if echo "$files" | grep -q "$p"; then fail "publishes $p"; else ok "leaves out $p"; fi
done
check "parent is the base" '[ "$(git rev-parse -q --verify "site-test^" || true)" = "$base" ]'
check "index.html is the site's" '[ "$(git show site-test:index.html)" = "$(git show HEAD:site/index.html)" ]'
# Every published file is in the branch, the same as in the commit (pages, CSS, pictures).
stale=$(git ls-tree -r --name-only HEAD site/ | sed 's|^site/||' |
  grep -Ev '^(tests/|tools/|\.work/|shots\.json$|README\.md$|\.gitignore$)' |
  while IFS= read -r f; do
    [ "$(git rev-parse -q --verify "site-test:$f" || true)" = "$(git rev-parse "HEAD:site/$f")" ] || echo "$f"
  done)
check "every site file published as committed" '[ -z "$stale" ]'
[ -z "$stale" ] || echo "  missing or different: $stale"
check "a page the site no longer has is gone" '! has site-test old-page.html'
check "running.html carries the beta notice" 'git show site-test:running.html | grep -Fq "class=\"beta-note\""'
check "HEAD unchanged" '[ "$(git rev-parse HEAD)" = "$before_head" ]'
check "still on main" '[ "$(git branch --show-current)" = main ]'
check "working tree unchanged" '[ -z "$(git status --porcelain)" ]'
check "remote untouched" '[ "$(git -C "$SCRATCH/remote.git" show-ref)" = "$before_remote" ]'
check "remote-tracking refs untouched" '[ "$(git for-each-ref refs/remotes)" = "$before_tracking" ]'
check "prints the push command" 'said "git push origin site-test:gh-pages"'
check "no temporary index left" no_index_left

# 2. A second run after a change moves the branch and names its old commit;
# a run with nothing new makes no commit.
first=$(git rev-parse site-test)
echo '<!-- v2 -->' >> site/index.html
git commit -q -am v2
check "second run" 'publish --base origin/gh-pages --branch site-test'
check "branch moved" '[ "$(git rev-parse site-test)" != "$first" ]'
check "old commit named" "said \"was at $(git rev-parse --short "$first")\""
check "nothing to publish" 'publish --base site-test --branch site-other && said "Nothing to publish"'
check "no branch made for nothing" '! git rev-parse -q --verify site-other > /dev/null'
check "no temporary index after nothing to publish" no_index_left

# 3. The defaults, and a base without .nojekyll.
check "defaults run" 'publish'
check "default branch made" 'git rev-parse -q --verify gh-pages-site > /dev/null'
check "plain base runs" 'publish --base origin/plain --branch site-plain'
check "adds .nojekyll" 'has site-plain .nojekyll'
check "no CNAME from nowhere" '! has site-plain CNAME'

# 4. A committed .work file still stays out.
setup
git add -f site/.work/backend.log
git commit -q -m "oops"
check "runs with committed .work" 'publish --base origin/gh-pages --branch site-test'
check "no .work in the tree" '! git ls-tree -r --name-only site-test | grep -q "^\.work/"'
check "no PIN in the tree" '! git grep -q "PIN 123456" site-test'

# 5. Uncommitted changes in what is published or checked stop it; in site/README.md they do not.
setup
echo '<!-- edit -->' >> site/index.html
check "stops on uncommitted changes" '! publish --base origin/gh-pages --branch site-test && said "uncommitted changes"'
check "no branch with uncommitted changes" '! git rev-parse -q --verify site-test > /dev/null'
git checkout -q -- site/index.html
echo 'note' >> site/README.md
check "runs with site/README.md changes" 'publish --base origin/gh-pages --branch site-test'
git checkout -q -- site
echo '# note' >> site/tools/capture.py
check "stops on uncommitted tools/ changes" '! publish --base origin/gh-pages --branch site-test3 && said "uncommitted changes"'
git checkout -q -- site
echo '# note' >> deploy/install.sh
check "stops on uncommitted install.sh changes" '! publish --base origin/gh-pages --branch site-test4 && said "uncommitted changes"'
git checkout -q -- deploy
echo 'note' >> docs/self-hosting.md
check "stops on uncommitted guide changes" '! publish --base origin/gh-pages --branch site-test5 && said "uncommitted changes"'
git checkout -q -- docs
echo 'note' >> README.md
check "stops on uncommitted root README.md changes" '! publish --base origin/gh-pages --branch site-test6 && said "uncommitted changes"'
git checkout -q -- README.md
echo '// weakened' >> site/tests/pages.test.mjs
check "stops on uncommitted test changes" '! publish --base origin/gh-pages --branch site-test2 && said "uncommitted changes"'

# 5b. A placeholder left on Home stops it.
setup
echo '<div class="placeholder">To do</div>' >> site/index.html
git commit -q -am placeholder
check "stops on a placeholder" '! publish --base origin/gh-pages --branch site-test && said "placeholder"'
check "no branch with a placeholder" '! git rev-parse -q --verify site-test > /dev/null'

# 6. Failing page checks stop it.
setup
sed 's|<html lang="en">|<html>|' site/running.html > site/running.tmp && mv site/running.tmp site/running.html
git commit -q -am broken
check "stops on failing checks" '! publish --base origin/gh-pages --branch site-test && said "page checks fail"'
check "no branch with failing checks" '! git rev-parse -q --verify site-test > /dev/null'

# 7. Branches in use, bad names and a missing base stop it.
setup
check "refuses the current branch" '! publish --base origin/gh-pages --branch main && said "checked out"'
check "main untouched" '[ "$(git rev-parse HEAD)" = "$(git rev-parse main)" ] && [ -z "$(git status --porcelain)" ]'
git branch other
git worktree add -q "$SCRATCH/wt" other
check "refuses a branch checked out elsewhere" '! publish --base origin/gh-pages --branch other && said "checked out"'
check "refuses a bad name" '! publish --base origin/gh-pages --branch "@{-1}" && said "bad branch name"'
for name in -m -M -d --delete; do
  check "refuses the name $name" "! publish --base origin/gh-pages --branch '$name' && said 'bad branch name'"
done
check "current branch kept its name" '[ "$(git branch --show-current)" = main ] && git rev-parse -q --verify main > /dev/null'
check "stops without a base" '! publish --base origin/nope --branch site-test && said "no base"'

# 8. A branch in the middle of a rebase is not moved.
setup
git checkout -q -b rb
echo rb > tests/x.txt
git commit -q -am rb
git checkout -q main
echo main > tests/x.txt
git commit -q -am main
git checkout -q rb
git rebase -q main > /dev/null 2>&1 || true
rb_before=$(git rev-parse rb)
check "refuses a branch being rebased" '! publish --base origin/gh-pages --branch rb && { said "could not move" || said "checked out"; }'
check "rebased branch not moved" '[ "$(git rev-parse rb)" = "$rb_before" ]'
check "no temporary index after a late refusal" no_index_left
git rebase --abort

if [ "$fails" -gt 0 ]; then
  echo "$fails failed"
  exit 1
fi
echo "all passed"
