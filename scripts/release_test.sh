#!/bin/sh
# ok and bad always succeed, so A && ok || bad is safe here.
# shellcheck disable=SC2015
# Tests scripts/release.sh in a throwaway repo with a local bare "origin".
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
fails=0
ok()  { echo "PASS  $1"; }
bad() { echo "FAIL  $1"; fails=$((fails + 1)); }
expect_refusal() { # name, message part, args...
  n=$1 m=$2; shift 2
  if out=$(cd "$T/w" && sh scripts/release.sh "$@" 2>&1); then bad "$n (it ran)";
  elif printf '%s' "$out" | grep -q "$m"; then ok "$n"; else bad "$n: $out"; fi
}

git init -q --bare -b main "$T/origin.git"
git init -q -b main "$T/w"
cd "$T/w"
git config user.name t; git config user.email t@example.invalid
mkdir -p scripts .github/scripts .github/workflows
cp "$ROOT/scripts/release.sh" scripts/
cp "$ROOT/.github/scripts/changelog-section.sh" .github/scripts/
printf 'jobs:\n  release:\n    env:\n      APP_IMAGE: v0.10.0\n' > .github/workflows/release-cli.yml
printf '# Changelog\n\n## Unreleased\n\n### New thing\n\nText.\n\n## v0.10.0 — 2026-12-20 · CLI cli-v0.11.5\n\n### Old\n' > CHANGELOG.md
git add -A; git commit -q -m init
git tag v0.9.0; git tag v0.10.0; git tag cli-v0.11.5
git remote add origin "$T/origin.git"; git push -q origin main --tags

expect_refusal "leading zero refused" "must look like" v0.011.0
expect_refusal "older than v0.10.0 refused (numeric compare)" "not newer" v0.9.5
expect_refusal "bad CLI version refused" "must look like cli-v" v0.11.0 cli-v0.11
expect_refusal "older CLI refused" "not newer than the last CLI" v0.11.0 cli-v0.11.4
echo x >> CHANGELOG.md
expect_refusal "uncommitted change refused" "commit or stash" v0.11.0
git checkout -q -- CHANGELOG.md
git clone -q "$T/origin.git" "$T/o2"; (cd "$T/o2" && git -c user.name=t -c user.email=t@e commit -q --allow-empty -m ahead && git push -q origin main)
expect_refusal "behind GitHub refused" "git pull" v0.11.0
git pull -q origin main
echo untracked > notes.txt

if out=$(sh scripts/release.sh v0.11.0 2>&1); then ok "release runs with an untracked file present"; else bad "release failed: $out"; fi
[ "$(git log -1 --format=%s)" = "release: v0.11.0 + cli-v0.11.6" ] && ok "one commit, CLI defaults to cli-v0.11.6" || bad "commit: $(git log -1 --format=%s)"
for t in v0.11.0 cli-v0.11.6; do
  [ "$(git cat-file -t "$t")" = tag ] && [ "$(git rev-parse "$t^{commit}")" = "$(git rev-parse HEAD)" ] && ok "$t is annotated, on the release commit" || bad "$t"
done
grep -q '^      APP_IMAGE: v0.11.0$' .github/workflows/release-cli.yml && ok "APP_IMAGE pinned to v0.11.0" || bad "APP_IMAGE"
sed -n 3,5p CHANGELOG.md | tr '\n' '|' | grep -Eq "^## Unreleased\|\|## v0\.11\.0 — [0-9]{4}-[0-9]{2}-[0-9]{2} · CLI cli-v0\.11\.6\|$" && ok "Unreleased renamed, new empty Unreleased on top" || bad "changelog: $(sed -n 3,5p CHANGELOG.md)"
[ "$(sh .github/scripts/changelog-section.sh v0.11.0)" = "$(printf '### New thing\n\nText.')" ] && ok "v0.11.0 section holds the notes" || bad "section"
git status --porcelain --untracked-files=no | grep -q . && bad "tree left dirty" || ok "tree clean after release"
ls CHANGELOG.md.* >/dev/null 2>&1 && bad "temporary file left" || ok "no temporary file left"
expect_refusal "empty Unreleased refused" "nothing under" v0.12.0
expect_refusal "an existing tag refused" "not newer\|already exists" v0.12.0 cli-v0.11.6

[ $fails = 0 ] && echo "release_test: ALL PASS" || { echo "release_test: $fails FAILED"; exit 1; }
