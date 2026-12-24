#!/usr/bin/env bash
# Puts the update file of a release on the "updates" branch, as
# <tag>/moggtify-runtime.js. Without its helper, Moggtify loads updates from
# there: Spotify's page can read files from raw.githubusercontent.com, but no
# release files. Runs before the release appears (.github/workflows/release.yml).
#
#   tools/publish-update.sh v1.2.3 dist/moggtify-runtime.js
set -euo pipefail

tag=$1 file=$2 branch=updates
export GIT_AUTHOR_NAME="github-actions[bot]" GIT_AUTHOR_EMAIL="41898282+github-actions[bot]@users.noreply.github.com"
export GIT_COMMITTER_NAME=$GIT_AUTHOR_NAME GIT_COMMITTER_EMAIL=$GIT_AUTHOR_EMAIL

# The branch holds nothing but these files, so it is written without a checkout.
GIT_INDEX_FILE=$(mktemp -u)
export GIT_INDEX_FILE
trap 'rm -f "$GIT_INDEX_FILE"' EXIT
parent=""
if [ -n "$(git ls-remote origin "refs/heads/$branch")" ]; then
  git fetch -q --depth=1 origin "refs/heads/$branch"
  parent=$(git rev-parse FETCH_HEAD)
  git read-tree "$parent"
fi
blob=$(git hash-object -w --no-filters "$file")
git update-index --add --cacheinfo "100644,$blob,$tag/moggtify-runtime.js"
tree=$(git write-tree)
if [ -n "$parent" ] && [ "$tree" = "$(git rev-parse "$parent^{tree}")" ]; then
  echo "$tag is already on $branch"
else
  commit=$(git commit-tree "$tree" ${parent:+-p "$parent"} -m "Moggtify $tag")
  git push -q origin "$commit:refs/heads/$branch"
  echo "$tag is on $branch now ($commit)"
fi

# A release must never offer an update that Spotify can't load.
[ -n "${GITHUB_REPOSITORY:-}" ] || exit 0
url="https://raw.githubusercontent.com/$GITHUB_REPOSITORY/$branch/$tag/moggtify-runtime.js"
for _ in $(seq 40); do
  if curl -fsSL "$url" | cmp -s - "$file"; then
    echo "$url works"
    exit 0
  fi
  sleep 10
done
echo "::error::$url doesn't serve the update"
exit 1
