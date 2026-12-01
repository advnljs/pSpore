"""Compare the release upgrade ZIP with the portable installation built alongside it."""

import hashlib
import json
import sys
from pathlib import Path
from zipfile import ZipFile


def file_index(archive, root):
    files = {}
    for item in archive.infolist():
        if item.is_dir():
            continue
        parent, slash, relative = item.filename.partition("/")
        if parent != root or not slash or relative in files:
            raise ValueError(f"Unexpected ZIP entry: {item.filename}")
        files[relative] = item
    return files


def digest(archive, entry):
    with archive.open(entry) as stream:
        sha = hashlib.sha256()
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            sha.update(block)
        return sha.hexdigest()


def check(condition, message):
    if not condition:
        raise ValueError(message)


def verify(full_zip, overlay_zip):
    with ZipFile(full_zip) as full, ZipFile(overlay_zip) as overlay:
        installed = file_index(full, "pSpore")
        contents = file_index(overlay, "upgrade")
        manifest = json.loads(overlay.read(contents["overlay-manifest.json"]))
        metadata = json.loads(full.read(installed["resources/app/package.json"]))
        version = metadata["version"]
        stem = f"windows-x64-pspore-desktop-{version}"
        check(full_zip.name == stem + ".zip" and overlay_zip.name == stem + "-overlay.zip", "Asset name mismatch")
        check((manifest["schemaVersion"], manifest["platform"], manifest["arch"], manifest["appVersion"]) ==
              (1, "win32", "x64", version), "Manifest version or platform mismatch")
        check(manifest["electronVersion"] == metadata["devDependencies"]["electron"], "Electron version mismatch")
        check(overlay_zip.stat().st_size < full_zip.stat().st_size, "Upgrade is larger than the full package")
        runtimes = {"pSpore.exe", "resources/node/node.exe"}
        check(set(manifest["runtimeSha256"]) == runtimes, "Unexpected runtime compatibility declaration")
        for name in runtimes:
            check(manifest["runtimeSha256"][name] == digest(full, installed[name]), f"Runtime mismatch: {name}")

        # Identify the product-owned files from the full ZIP independently of the builder's list.
        expected = {name for name in installed if
                    (name.startswith("resources/") and not name.startswith("resources/node/")) or
                    ("/" not in name and (name.endswith(".cmd") or name in {"LICENSE-pSpore.txt", "README-Windows.txt"}))}
        payload = {name.removeprefix("payload/") for name in contents if name.startswith("payload/")}
        check(set(manifest["files"]) == payload == expected, "Full ZIP, upgrade payload and manifest paths differ")
        helpers = set(contents) - {"payload/" + name for name in payload}
        check(helpers == {"overlay-manifest.json", "apply-overlay.mjs", "overlay-layout.mjs",
                          "覆盖升级.cmd", "Upgrade pSpore.cmd"}, "Unexpected contents outside the upgrade payload")
        launcher = overlay.read(contents["Upgrade pSpore.cmd"])
        check(launcher == overlay.read(contents["覆盖升级.cmd"]), "The two upgrade launchers differ")
        check(manifest["runtimeSha256"]["resources/node/node.exe"].encode() in launcher,
              "The launcher does not select the verified embedded Node")
        for name in sorted(payload):
            expected_hash = manifest["files"][name]
            check(expected_hash == digest(full, installed[name]) == digest(overlay, contents["payload/" + name]),
                  f"File mismatch: {name}")
        print(f"{stem}: {len(payload)} application files match both archives and both runtimes match the manifest.")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("Usage: verify-archives.py FULL.zip OVERLAY.zip")
    verify(Path(sys.argv[1]), Path(sys.argv[2]))
