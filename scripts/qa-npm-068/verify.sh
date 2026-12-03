#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ $# -ne 1 ]]; then
  printf '%s\n' 'Usage: verify.sh <candidate.tgz>' >&2
  exit 2
fi
candidate="$(realpath -- "$1")"
script_dir="$(cd -- "$(dirname -- "$0")" && pwd -P)"
[[ "$(uname -s)" == Linux && "$(id -u)" -ne 0 ]]
[[ "$(node -p 'process.versions.node.split(".")[0]')" == 24 ]]
scratch="$(mktemp -d /tmp/pspore-npm-preflight.XXXXXXXX)"
printf 'npm acceptance work directory %s\n' "$scratch"
mkdir "$scratch"/{pack,prefix,outside}
touch "$scratch"/{user,global}.npmrc
trap 'rm -rf -- "$scratch"' EXIT
cd "$scratch/outside"

npm_public() {
  env -u NPM_TOKEN -u NODE_AUTH_TOKEN -u npm_config_auth -u npm_config__auth -u npm_config__authToken \
    npm --userconfig "$scratch/user.npmrc" --globalconfig "$scratch/global.npmrc" \
    --registry https://registry.npmjs.org --cache "$scratch/npm-cache" --no-audit --no-fund "$@"
}

printf 'Candidate package %s\n' "$candidate"
sha256sum "$candidate"
version="$(python3 - "$candidate" <<'PYTHON'
import hashlib
import json
from pathlib import Path, PurePosixPath
import struct
import sys
import tarfile

archive_path = Path(sys.argv[1])
with tarfile.open(archive_path, "r:gz") as archive:
    names = set()
    for entry in archive.getmembers():
        path = PurePosixPath(entry.name)
        assert len(path.parts) >= 2 and path.parts[0] == "package" and ".." not in path.parts, entry.name
        assert entry.isfile() and str(path) == entry.name and entry.name not in names, entry.name
        names.add(entry.name)
        if path.parts[1] == "dist":
            assert len(path.parts) >= 3 and (path.name == ".gitkeep" or not (path.parts[2] == "bundled-skills" and "bin" in path.parts[3:])), entry.name
        else:
            assert str(path) in {
                "package/package.json", "package/README.md", "package/README.zh-CN.md", "package/LICENSE",
            }, entry.name
    def read(name):
        return archive.extractfile("package/" + name).read()
    package = json.loads(read("package.json"))
    assert package["name"] == "p-spore"
    assert "electron" not in package["dependencies"]
    assert package["bin"] == dict(pspore="dist/cli/main.js", **{"p-spore": "dist/cli/main.js"})
    assets = "dist/platform/private-storage/"
    assert {name for name in names if name.startswith("package/" + assets)} == {
        "package/" + assets + name for name in ("asset.json", "PsporePrivateStorage.c", "PsporePrivateStorage.exe")
    }
    manifest = json.loads(read(assets + "asset.json"))
    binary = read(assets + "PsporePrivateStorage.exe")
    assert binary.startswith(b"MZ") and len(binary) == manifest["size"] and len(binary) >= 64
    assert hashlib.sha256(binary).hexdigest() == manifest["sha256"]
    source = read(assets + "PsporePrivateStorage.c")
    assert source and b"\r\n" not in source
    assert hashlib.sha256(source).hexdigest() == manifest["sourceSha256"]
    pe_offset = struct.unpack_from("<I", binary, 0x3c)[0]
    optional_start = pe_offset + 24
    assert pe_offset >= 64 and optional_start <= len(binary)
    assert binary[pe_offset:pe_offset + 6] == b"PE\0\0\x64\x86"
    optional_size, characteristics = struct.unpack_from("<HH", binary, pe_offset + 20)
    assert characteristics & 0x2002 == 0x0002
    assert optional_size >= 112 and optional_start + optional_size <= len(binary)
    assert struct.unpack_from("<H", binary, optional_start)[0] == 0x20b
    assert struct.unpack_from("<H", binary, optional_start + 68)[0] == 3
    directory_count = struct.unpack_from("<I", binary, optional_start + 108)[0]
    assert 112 + directory_count * 8 <= optional_size
    if directory_count > 14:
        assert struct.unpack_from("<Q", binary, optional_start + 112 + 14 * 8)[0] == 0
    print(f"AMD64 PE32+ console image with no CLR header: {manifest['sha256']}", file=sys.stderr)
    print(package["version"])
PYTHON
)"
npm_public install --global --prefix "$scratch/prefix" "$candidate"
python3 - "$candidate" "$scratch/prefix" <<'PYTHON'
from pathlib import Path
import sys
import tarfile

archive, prefix = map(Path, sys.argv[1:])
root = prefix / "lib" / "node_modules" / "p-spore"
for alias in ("p-spore", "pspore"):
    assert (prefix / "bin" / alias).resolve(strict=True) == (root / "dist" / "cli" / "main.js").resolve(strict=True)
with tarfile.open(archive) as package:
    members = package.getmembers()
    assert len(members) == 704
    for entry in members:
        path = root / entry.name.removeprefix("package/")
        assert package.extractfile(entry).read() == path.read_bytes(), entry.name
print(f"Verified {len(members)} installed tar members and both Linux shims")
PYTHON
alias_a="$("$scratch/prefix/bin/p-spore" version)"
alias_b="$("$scratch/prefix/bin/pspore" --version)"
[[ "$alias_a" == "$alias_b" && "$alias_a" == "pSpore $version ("* ]]
[[ "$version" == 0.1.68 ]]
printf '%s\n' "$alias_a"
python3 "$script_dir/driver.py" "$scratch/prefix" "$scratch"
