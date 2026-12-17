"""Compare the release upgrade ZIP with the portable installation built alongside it."""

import hashlib
import json
import re
import sys
from pathlib import Path
from zipfile import ZipFile


LOCALE_FILES = {f"locales/{locale}.pak" for locale in ("en-US", "en-GB", "zh-CN", "zh-TW")}
CHROMIUM_ASSETS = {"icudtl.dat", "LICENSE", "LICENSES.chromium.html"}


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


def verify(full_zip, overlay_zip, electron_zip=None):
    with ZipFile(full_zip) as full, ZipFile(overlay_zip) as overlay:
        installed = file_index(full, "pSpore")
        contents = file_index(overlay, "upgrade")
        manifest = json.loads(overlay.read(contents["overlay-manifest.json"]))
        metadata = json.loads(full.read(installed["resources/app/package.json"]))
        version = metadata["version"]
        semver = re.fullmatch(r"(\d+)\.(\d+)\.(\d+)(?:[-+].+)?", version)
        check(semver is not None, "Invalid app version")
        slim_locales = tuple(map(int, semver.groups())) >= (0, 1, 57)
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
        if slim_locales:
            check({name for name in installed if name.startswith("locales/")} == LOCALE_FILES,
                  "Full ZIP must contain exactly the four English and Chinese Chromium locale files")
            expected.update(LOCALE_FILES)
        for name in CHROMIUM_ASSETS:
            check(name in installed and installed[name].file_size > 0, f"Missing Chromium asset: {name}")
        if electron_zip is not None:
            with ZipFile(electron_zip) as electron:
                assets = CHROMIUM_ASSETS | (LOCALE_FILES if slim_locales else set())
                for name in sorted(assets):
                    check(digest(full, installed[name]) == digest(electron, name),
                          f"Chromium asset differs from the original Electron ZIP: {name}")
        payload = {name.removeprefix("payload/") for name in contents if name.startswith("payload/")}
        check(set(manifest["files"]) == payload == expected, "Full ZIP, upgrade payload and manifest paths differ")
        helpers = set(contents) - {"payload/" + name for name in payload}
        check(helpers == {"overlay-manifest.json", "apply-overlay.mjs", "overlay-layout.mjs",
                          "overlay-processes.mjs", "overlay-gui.ps1", "overlay-discovery.ps1", "app/powershell-result.mjs",
                          "覆盖升级.cmd", "Upgrade pSpore.cmd", "Win10 Console Upgrade.cmd"}, "Unexpected contents outside the upgrade payload")
        console = overlay.read(contents["Win10 Console Upgrade.cmd"]).split(b"\r\n@@PSPORE-FILE@@\r\n")
        check(len(console) == 5 and manifest["runtimeSha256"]["resources/node/node.exe"].encode() in console[0],
              "Missing console upgrade scripts or runtime pin")
        check(overlay.read(contents["app/powershell-result.mjs"]) == full.read(installed["resources/app/powershell-result.mjs"]),
              "Upgrade and shortcut PowerShell helpers differ")
        launcher = overlay.read(contents["Upgrade pSpore.cmd"])
        check(launcher == overlay.read(contents["覆盖升级.cmd"]), "The two upgrade launchers differ")
        check(manifest["runtimeSha256"]["resources/node/node.exe"].encode() in launcher,
              "The launcher does not select the verified embedded Node")
        for script in ("overlay-gui.ps1", "overlay-discovery.ps1"):
            check(overlay.read(contents[script]).startswith(b"\xef\xbb\xbf"),
                  f"{script} needs a UTF-8 BOM for Windows PowerShell")
        for name in sorted(payload):
            expected_hash = manifest["files"][name]
            check(expected_hash == digest(full, installed[name]) == digest(overlay, contents["payload/" + name]),
                  f"File mismatch: {name}")
        print(f"{stem}: {len(payload)} application files match both archives and both runtimes match the manifest.")


if __name__ == "__main__":
    if len(sys.argv) not in (3, 4):
        raise SystemExit("Usage: verify-archives.py FULL.zip OVERLAY.zip [ELECTRON.zip]")
    verify(*map(Path, sys.argv[1:]))
