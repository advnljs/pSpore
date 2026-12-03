#!/usr/bin/env bash
set -euo pipefail
candidate=0a2a7cfb83af45db71a3cfd00d2aafb6f14971d1
expected=4ce6411adcfa31e8f80dac2fe076b4c4545887162545e0a39afbb38a90849a88
out=$(realpath "$1")
work=$(mktemp -d /tmp/pspore-067-pack.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/stage"
git archive "$candidate" -- dist package.json README.md LICENSE | tar -xf - -C "$work/stage"
if [[ $(npm --version) == 12.1.0 ]]; then
  packer=(npm)
else
  npm install --prefix "$work/npm" --no-audit --no-fund --ignore-scripts --silent npm@12.1.0
  packer=(node "$work/npm/node_modules/npm/bin/npm-cli.js")
fi
(
  cd "$work/stage"
  "${packer[@]}" pack --offline --ignore-scripts --silent --pack-destination "$out"
)
archive="$out/p-spore-0.1.67.tgz"
actual=$(sha256sum "$archive" | cut -d ' ' -f 1)
[[ "$actual" == "$expected" ]] || { printf 'Unexpected candidate SHA-256 %s\n' "$actual" >&2; exit 1; }
[[ $(wc -c < "$archive") -eq 915474 ]]
printf '%s  %s\n' "$actual" "${archive##*/}" > "$out/p-spore-0.1.67.tgz.sha256"
printf 'Candidate commit %s\n' "$candidate"
printf 'Candidate SHA-256 %s\n' "$actual"
python3 - "$archive" "$work/stage" <<'PY'
from pathlib import Path
import sys
import tarfile
archive, root = map(Path, sys.argv[1:])
manifest = {"package/" + p.relative_to(root).as_posix(): p for p in root.rglob("*") if p.is_file()}
assert all(name.endswith("/bin/.gitkeep") for name in manifest if name.startswith("package/dist/bundled-skills/") and "/bin/" in name)
with tarfile.open(archive) as tar:
    entries = tar.getmembers()
    assert len(entries) == len(manifest) == 704 and {row.name for row in entries} == manifest.keys()
    for row in entries:
        assert row.isfile() and tar.extractfile(row).read() == manifest[row.name].read_bytes()
print(f"Verified {len(entries)} tar members against Git-only payload")
PY
