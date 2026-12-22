#!/bin/sh
# Prepare a release on main: CHANGELOG section, CLI image pin, one commit, two tags. Pushes nothing.
# Usage: sh scripts/release.sh vX.Y.Z [cli-vX.Y.Z]   (the CLI version defaults to the last one, patch + 1)
set -eu
die() { echo "release: $*" >&2; exit 1; }
num='(0|[1-9][0-9]*)'
canon() { case $2 in *"
"*) return 1 ;; esac; printf '%s\n' "$2" | grep -Eqx "$1$num\\.$num\\.$num"; }
# newest canonical tag with prefix $1 (v or cli-v), compared numerically
last_tag() {
  git tag -l "$1*" | while read -r t; do canon "$1" "$t" && printf '%s %s\n' "${t#"$1"}" "$t"; done \
    | sort -t. -k1,1n -k2,2n -k3,3n | tail -1 | cut -d' ' -f2
}
# true when version $1 is greater than $2 (both X.Y.Z)
greater() {
  awk -v a="$1" -v b="$2" 'BEGIN { split(a, x, "."); split(b, y, ".");
    for (i = 1; i <= 3; i++) { if (x[i] + 0 > y[i] + 0) exit 0; if (x[i] + 0 < y[i] + 0) exit 1 } exit 1 }'
}

[ $# -ge 1 ] && [ $# -le 2 ] || die "usage: sh scripts/release.sh vX.Y.Z [cli-vX.Y.Z]"
cd "$(git rev-parse --show-toplevel)"
img=$1
canon v "$img" || die "the image version must look like v0.11.0, not $img"
[ "$(git branch --show-current)" = main ] || die "switch to main first"
[ -z "$(git status --porcelain --untracked-files=no)" ] || die "commit or stash your changes first"

git fetch --quiet --tags origin main || die "cannot reach GitHub (git fetch failed)"
git merge-base --is-ancestor origin/main HEAD || die "GitHub's main has commits you don't have: run git pull first"

last_img=$(last_tag v)
[ -z "$last_img" ] || greater "${img#v}" "${last_img#v}" || die "$img is not newer than the last image $last_img"
last_cli=$(last_tag cli-v)
if [ $# -eq 2 ]; then
  cli=$2
  canon cli-v "$cli" || die "the CLI version must look like cli-v0.11.6, not $cli"
else
  [ -n "$last_cli" ] || die "no earlier CLI tag: give the CLI version"
  cli="${last_cli%.*}.$((${last_cli##*.} + 1))"
fi
[ -z "$last_cli" ] || greater "${cli#cli-v}" "${last_cli#cli-v}" || die "$cli is not newer than the last CLI $last_cli"
for t in "$img" "$cli"; do
  ! git rev-parse -q --verify "refs/tags/$t" >/dev/null || die "tag $t already exists"
done

sh .github/scripts/changelog-section.sh Unreleased CHANGELOG.md >/dev/null 2>&1 \
  || die "CHANGELOG.md has nothing under ## Unreleased"
[ "$(grep -c '^## Unreleased$' CHANGELOG.md)" = 1 ] || die "CHANGELOG.md needs exactly one '## Unreleased' line"
wf=.github/workflows/release-cli.yml
[ "$(grep -cE '^ *APP_IMAGE: v[0-9.]+$' "$wf")" = 1 ] || die "$wf needs exactly one APP_IMAGE line"

heading="## $img — $(date +%Y-%m-%d) · CLI $cli"
undo_files="nothing is committed; put the two files back with: git restore CHANGELOG.md $wf"
tmp=$(mktemp CHANGELOG.md.XXXXXX); trap 'rm -f "$tmp"' EXIT
awk -v h="$heading" '$0 == "## Unreleased" { print; print ""; print h; next } { print }' CHANGELOG.md > "$tmp" || die "$undo_files"
cat "$tmp" > CHANGELOG.md
sed -E "s/^( *APP_IMAGE: )v[0-9.]+\$/\\1$img/" "$wf" > "$tmp" || die "$undo_files"
cat "$tmp" > "$wf"
grep -q "^ *APP_IMAGE: $img\$" "$wf" || die "APP_IMAGE was not set; $undo_files"

git commit -q -m "release: $img + $cli" -- CHANGELOG.md "$wf" || die "$undo_files"
undo="git tag -d $img $cli 2>/dev/null; git reset --keep HEAD~1"
git tag -a "$img" -m "Mathion $img" || die "tagging failed; undo with: $undo"
git tag -a "$cli" -m "Mathion CLI $cli" || die "tagging failed; undo with: $undo"

cat <<MSG
Prepared $img (server image) and $cli (CLI) in one commit. Check it with: git show HEAD

Publish both with:
  git push --atomic --no-follow-tags origin main $img $cli

The CLI release waits for the server release to finish. To undo before pushing:
  $undo
After pushing, never move or delete the tags: if a release workflow fails, re-run it on GitHub
(Actions), or fix the cause and release new versions.
MSG
