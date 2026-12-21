#!/bin/sh
# Print the body of CHANGELOG.md's "## <tag>" section; fail when it is missing or empty.
tag=$1; file=${2:-CHANGELOG.md}
[ -n "$tag" ] || { echo "usage: changelog-section.sh vX.Y.Z [CHANGELOG.md]" >&2; exit 2; }
body=$(awk -v t="$tag" '
  /^## / { if (on) exit; h = $0; sub(/^## /, "", h); split(h, w, " "); on = (w[1] == t); next }
  on' "$file")
[ -n "$(printf '%s' "$body" | tr -d '[:space:]')" ] || { echo "CHANGELOG.md has no \"## $tag\" section: add it before tagging" >&2; exit 1; }
printf '%s\n' "$body" | sed -e '/./,$!d'
