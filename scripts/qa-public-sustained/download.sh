#!/usr/bin/env bash
set -euo pipefail
record=$(cd "$(dirname "$0")" && pwd)
stage=$1
tag=v0.1.66
asset=linux-x64-pspore-desktop-0.1.66.zip
sha=$(jq -er .commit "$record/identity.json")
mkdir -p "$stage/input" "$stage/install"
deadline=$((SECONDS + 480))
until gh release view "$tag" --repo "$GITHUB_REPOSITORY" --json isDraft,publishedAt,tagName 2>/dev/null |
    jq -e --arg tag "$tag" '(.tagName == $tag) and (.isDraft == false) and (.publishedAt != null)' >/dev/null; do
  if ((SECONDS >= deadline)); then
    echo 'The official release was not public before the download deadline.' >&2
    exit 1
  fi
  sleep 10
done
tag_name="refs/tags/${tag}^{}"
observed=$(git ls-remote "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY.git" "$tag_name" | awk '{print $1}')
[[ "$observed" == "$sha" ]] || { echo 'The published tag does not resolve to the expected immutable commit.' >&2; exit 1; }
gh release download "$tag" --repo "$GITHUB_REPOSITORY" --dir "$stage/input"   --pattern "$asset" --pattern "$asset.sha256"
read -r expected filename < "$stage/input/$asset.sha256"
[[ "$expected" =~ ^[a-f0-9]{64}$ && "${filename#\*}" == "$asset" ]]
actual=$(sha256sum "$stage/input/$asset" | awk '{print $1}')
[[ "$actual" == "$expected" && "$actual" == "$(jq -er .assetSha256 "$record/identity.json")" ]]
printf '%s\n' "$actual" > "$stage/archive-sha256"
unzip -q "$stage/input/$asset" -d "$stage/install"
[[ -x "$stage/install/${asset%.zip}/pspore-desktop" ]]
[[ -f "$stage/install/${asset%.zip}/resources/app.asar" ]]
rm -- "$stage/input/$asset"
