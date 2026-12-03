#!/usr/bin/env bash
set -euo pipefail
candidate=20729d115219d304b1d056e467fdb37f899b43c7
expected=abe3a6a58127cae897cabe388baeeef866738b6c0141c28119c92d36a672a459
out=$(realpath "$1")
work=$(mktemp -d /tmp/pspore-066-pack.XXXXXXXX)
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
archive="$out/p-spore-0.1.66.tgz"
actual=$(sha256sum "$archive" | cut -d ' ' -f 1)
[[ "$actual" == "$expected" ]] || { printf 'Unexpected candidate SHA-256 %s\n' "$actual" >&2; exit 1; }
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
    assert len(entries) == len(manifest) and {row.name for row in entries} == manifest.keys()
    for row in entries:
        assert row.isfile() and tar.extractfile(row).read() == manifest[row.name].read_bytes()
print(f"Verified {len(entries)} tar members against Git-only payload")
PY
