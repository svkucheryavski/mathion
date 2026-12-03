#!/bin/sh
# Commits the committed site/ on top of gh-pages into a local branch; never pushes.
# Usage: sh site/tools/publish.sh [--base <ref>] [--branch <name>]
set -eu

base=origin/gh-pages
branch=gh-pages-site

die() { echo "publish: $*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case $1 in
    --base | --branch)
      [ $# -ge 2 ] || die "$1 needs a value"
      if [ "$1" = --base ]; then base=$2; else branch=$2; fi
      shift 2
      ;;
    -h | --help)
      sed -n '3s/^# //p' "$0"
      exit 0
      ;;
    *) die "unknown option: $1" ;;
  esac
done

root=$(git rev-parse --show-toplevel) || die "not inside a git repository"
cd "$root"
command -v node > /dev/null || die "node not found; the page checks need it"

base_commit=$(git rev-parse -q --verify "$base^{commit}") ||
  die "no base '$base'; run 'git fetch origin' first"
# --branch rejects a leading dash; refs/heads/ rejects @{-1}.
{ git check-ref-format --branch "$branch" > /dev/null 2>&1 && git check-ref-format "refs/heads/$branch"; } ||
  die "bad branch name '$branch'"
if git worktree list --porcelain | grep -Fqx "branch refs/heads/$branch"; then
  die "'$branch' is checked out; name another branch"
fi

# Published files, and every file the checks read, must match the commit.
head=$(git rev-parse HEAD)
checked="site README.md deploy/install.sh docs/self-hosting.md backend/pyproject.toml frontend/package.json cli/go.mod"
dirty=$(GIT_OPTIONAL_LOCKS=0 git status --porcelain -- $checked ':!site/README.md' ':!site/.gitignore')
[ -z "$dirty" ] || die "site/ or a file its checks read has uncommitted changes; commit them first:
$dirty"
if git grep -q 'class="placeholder"' "$head" -- site/index.html; then
  die "Home still has a placeholder; write that text first"
fi

echo "Checking the pages…"
node --test site/tests/ > /dev/null 2>&1 || die "the page checks fail; run 'node --test site/tests/' to see why"

# A private index, so the real one and the working tree stay untouched.
GIT_INDEX_FILE="$(git rev-parse --absolute-git-dir)/publish-index.$$"
export GIT_INDEX_FILE
trap 'rm -f "$GIT_INDEX_FILE" "$GIT_INDEX_FILE.lock"' EXIT
trap 'exit 130' INT TERM HUP

git read-tree "$head:site"
left_out="tests tools shots.json README.md .gitignore .work"
# Index-only removal; the working tree at the repo root is never compared.
git ls-files -z -- $left_out | git update-index --force-remove -z --stdin
left=$(git ls-files -- $left_out) || die "could not read the temporary index"
[ -z "$left" ] || die "could not leave out: $left_out"

# GitHub Pages files kept from the base unless the site has its own.
for keep in .nojekyll CNAME; do
  [ -z "$(git ls-files -- "$keep")" ] || continue
  blob=$(git rev-parse -q --verify "$base_commit:$keep" || true)
  if [ -z "$blob" ] && [ "$keep" = .nojekyll ]; then
    blob=$(git hash-object -w --stdin < /dev/null)
  fi
  [ -z "$blob" ] || git update-index --add --cacheinfo "100644,$blob,$keep"
done
tree=$(git write-tree)

if [ "$tree" = "$(git rev-parse "$base_commit^{tree}")" ]; then
  echo "Nothing to publish: '$base' already has this site."
  exit 0
fi

commit=$(git commit-tree "$tree" -p "$base_commit" -m "Publish the site from $(git rev-parse --short "$head")")
old=$(git rev-parse -q --verify "refs/heads/$branch" || true)
# branch -f refuses a branch in use by any worktree, rebases included.
git branch -f -- "$branch" "$commit" > /dev/null || die "could not move '$branch'"

remote=
target=
full=$(git rev-parse --symbolic-full-name "$base" 2> /dev/null || true)
for r in $(git remote); do
  case $full in
    "refs/remotes/$r/"*)
      remote=$r
      target=${full#"refs/remotes/$r/"}
      ;;
  esac
done

echo "Committed $(git rev-parse --short "$commit") on '$branch' ($(git ls-tree -r --name-only "$commit" | wc -l | tr -d ' ') files, on top of $base)."
[ -z "$old" ] || echo "'$branch' was at $(git rev-parse --short "$old") before."
echo "Look at it with: git show --stat $branch"
if [ -n "$remote" ] && [ "$target" != HEAD ]; then
  echo "To publish it, push it yourself:"
  echo "  git push $remote $branch:$target"
else
  echo "To publish it, push '$branch' to your gh-pages branch yourself."
fi
