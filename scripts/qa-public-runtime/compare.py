"""Compare published pSpore application script bytes with their immutable source."""
from collections import Counter
from hashlib import sha256
from pathlib import Path, PurePosixPath
import argparse
import io
import json
import struct
import subprocess
import tarfile
import zipfile

VERSION = "0.1.66"
TAG = "v" + VERSION
COMMIT = "d2ab0bdd52d0cb44941a68aa58b82ac0c0096cd1"
PREVIOUS = "64292d98499de2fd8d68918a5995638180c180f8"
NPM_SHA = "f8a9fca4fca1efe85b248be17fe2989d891a05bd0205e09a1ce1d8c73a16ab30"
SCRIPT_SUFFIXES = {".js", ".cjs", ".mjs"}
NATIVE_FILES = (
    "dist/shell/windows-process-diagnostic.ps1",
    "dist/platform/private-storage/PsporePrivateStorage.exe",
)
INSTALLATIONS = (
    ("Windows x64 full", "windows-x64", ""),
    ("Windows x64 overlay", "windows-x64", "-overlay"),
    ("Linux x64 full", "linux-x64", ""),
    ("Linux ARM64 full", "linux-arm64", ""),
)


def git(*args):
    return subprocess.check_output(["git", *args])


def digest_stream(stream):
    digest = sha256()
    for block in iter(lambda: stream.read(1 << 20), b""):
        digest.update(block)
    return digest.hexdigest()


def digest_path(path):
    with path.open("rb") as stream:
        return digest_stream(stream)


def is_script(path):
    return PurePosixPath(path).suffix in SCRIPT_SUFFIXES


def scripts_and_native(tar, prefix):
    names = [member.name for member in tar.getmembers() if member.isfile()]
    assert len(names) == len(set(names))
    scripts, native = {}, {}
    for name in names:
        if not name.startswith(prefix + "dist/"):
            continue
        key = name.removeprefix(prefix)
        if is_script(key) or key in NATIVE_FILES:
            with tar.extractfile(name) as stream:
                (native if key in NATIVE_FILES else scripts)[key] = digest_stream(stream)
    return scripts, native


def git_distribution(commit):
    with tarfile.open(fileobj=io.BytesIO(git("archive", commit, "--", "dist"))) as tar:
        return scripts_and_native(tar, "")


def zip_digest(path, metadata):
    expected, filename = path.with_name(path.name + ".sha256").read_text().split()
    assert filename.lstrip("*") == path.name, path.name
    actual = digest_path(path)
    assert actual == expected and metadata[path.name]["digest"] == f"sha256:{actual}", path.name
    assert path.stat().st_size == metadata[path.name]["size"], path.name
    return actual


def zip_names(z):
    names = [member.filename for member in z.infolist() if not member.is_dir()]
    assert len(names) == len(set(names)), z.filename
    return names


def asar_entries(node, path=""):
    if "files" in node:
        for name, child in node["files"].items():
            yield from asar_entries(child, f"{path}/{name}".lstrip("/"))
    else:
        yield path, node


def linux_distribution(z, names, arch):
    [asar] = [name for name in names if name.endswith("/resources/app.asar")]
    root = asar.removesuffix("resources/app.asar")
    data = z.read(asar)
    length_of_size, header_size, payload_size, json_size = struct.unpack("<4I", data[:16])
    assert length_of_size == 4 and header_size == payload_size + 4
    assert (json_size + 3) // 4 * 4 + 8 == header_size <= len(data) - 8
    header = json.loads(data[16:16 + json_size])
    data_start = 8 + header_size

    def member(path, entry):
        assert "link" not in entry, path
        if entry.get("unpacked", False):
            body = z.read(f"{asar}.unpacked/{path}")
        else:
            start = data_start + int(entry["offset"])
            assert data_start <= start <= len(data) - entry["size"], path
            body = data[start:start + entry["size"]]
        assert len(body) == entry["size"], path
        if "integrity" in entry:
            assert sha256(body).hexdigest() == entry["integrity"]["hash"], path
        return body

    assert json.loads(member("package.json", header["files"]["package.json"]))["version"] == VERSION
    scripts, native, unpacked = {}, {}, set()
    for path, entry in asar_entries(header["files"]["dist"], "dist"):
        if not is_script(path) and path not in NATIVE_FILES:
            continue
        digest = sha256(member(path, entry)).hexdigest()
        (native if path in NATIVE_FILES else scripts)[path] = digest
        if is_script(path) and entry.get("unpacked", False):
            unpacked.add(f"{asar}.unpacked/{path}")
    assert unpacked == {name for name in names if name.startswith(f"{asar}.unpacked/dist/") and is_script(name)}
    architecture = {}
    for executable in ("pspore-desktop", "resources/native/pspore-startup"):
        with z.open(root + executable) as stream:
            elf = stream.read(64)
        assert elf[:6] == b"\x7fELF\x02\x01", executable
        [machine] = struct.unpack_from("<H", elf, 18)
        assert machine == (62 if arch == "linux-x64" else 183), executable
        architecture[executable] = machine
    return scripts, native, {"appContainer": asar, "asarSha256": sha256(data).hexdigest(),
                             "unpackedDistScripts": len(unpacked), "elfMachines": architecture}


def windows_distribution(z, names):
    [package] = [name for name in names if name.endswith("/resources/app/package.json")]
    root = package.removesuffix("package.json")
    install = root.removesuffix("resources/app/")
    assert json.loads(z.read(package))["version"] == VERSION
    scripts, native, support = {}, {}, {}
    for name in names:
        if name.startswith(root + "dist/"):
            key = name.removeprefix(root)
            if is_script(key) or key in NATIVE_FILES:
                (native if key in NATIVE_FILES else scripts)[key] = sha256(z.read(name)).hexdigest()
        elif name.startswith(install + "resources/") and not name.startswith(root) and is_script(name):
            support[name.removeprefix(install)] = sha256(z.read(name)).hexdigest()
    return scripts, native, support, root, install


def assert_same_files(actual, expected, source):
    assert actual.keys() == expected.keys(), {
        "source": source, "missing": sorted(expected.keys() - actual.keys()),
        "unexpected": sorted(actual.keys() - expected.keys()),
    }
    assert actual == expected, {"source": source, "different": [name for name in expected if actual[name] != expected[name]]}


def overlay_identities(z, install, application, runtimes):
    top = install.removesuffix("payload/")
    assert top != install, install
    manifest = json.loads(z.read(top + "overlay-manifest.json"))
    assert manifest["appVersion"] == VERSION and manifest["platform"] == "win32" and manifest["arch"] == "x64"
    expected = {application.removeprefix(install) + path: sha for path, sha in runtimes["scripts"].items()}
    assert all(manifest["files"][path] == sha for path, sha in expected.items())
    assert manifest["runtimeSha256"] == runtimes["runtimeSha256"]
    assert all(install + path not in z.namelist() for path in runtimes["runtimeSha256"])
    wrappers = {}
    for file in ("apply-overlay.mjs", "overlay-processes.mjs", "overlay-layout.mjs", "overlay-gui.ps1", "overlay-discovery.ps1"):
        body = z.read(top + file)
        tagged = git("show", f"{COMMIT}:scripts/windows/{file}")
        normalized = body.removeprefix(b"\xef\xbb\xbf").replace(b"\r\n", b"\n")
        assert normalized == tagged, file
        if file.endswith(".ps1"):
            assert body.startswith(b"\xef\xbb\xbf"), file
        wrappers[file] = {"sha256": sha256(body).hexdigest(), "exactTagBytes": body == tagged}
    template = git("show", f"{COMMIT}:scripts/windows/apply-overlay.cmd").decode()
    expected_launcher = template.replace("__PSPORE_EMBEDDED_NODE_SHA256__", runtimes["runtimeSha256"]["resources/node/node.exe"])
    for label in ("Upgrade pSpore.cmd", "覆盖升级.cmd"):
        assert z.read(top + label).decode().replace("\r\n", "\n") == expected_launcher.replace("\r\n", "\n")
    return {"manifestScripts": len(expected), "retainedRuntimeSha256": manifest["runtimeSha256"], "wrappers": wrappers}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("assets", type=Path)
    parser.add_argument("npm", type=Path)
    parser.add_argument("metadata", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    assert git("rev-parse", f"{TAG}^{{commit}}").decode().strip() == COMMIT
    assert git("rev-parse", f"{TAG}^{{tag}}").decode().strip() != COMMIT
    release = json.loads(args.metadata.read_text())
    assert release["tag_name"] == TAG and not release["draft"] and release["published_at"]
    metadata = {asset["name"]: asset for asset in release["assets"]}
    expected, tag_native = git_distribution(COMMIT)
    previous, _ = git_distribution(PREVIOUS)
    with tarfile.open(args.npm) as tar:
        assert digest_path(args.npm) == NPM_SHA
        assert json.load(tar.extractfile("package/package.json"))["version"] == VERSION
        npm, npm_native = scripts_and_native(tar, "package/")
    assert_same_files(npm, expected, "frozen npm")
    assert_same_files(npm_native, tag_native, "frozen npm Windows helper files")

    platforms = {}
    full = {}
    for label, platform, variant in INSTALLATIONS:
        asset = f"{platform}-pspore-desktop-{VERSION}{variant}.zip"
        path = args.assets / asset
        checksum = zip_digest(path, metadata)
        with zipfile.ZipFile(path) as z:
            names = zip_names(z)
            if platform.startswith("linux"):
                scripts, native, extras = linux_distribution(z, names, platform)
                assert all(tag_native[key] == digest for key, digest in native.items())
            else:
                scripts, native, support, app, install = windows_distribution(z, names)
                assert_same_files(native, tag_native, label + " Windows helper files")
                extras = {"appContainer": app}
                if not variant:
                    full = {"scripts": scripts, "support": support, "runtimeSha256": {}}
                    for executable in ("pSpore.exe", "resources/node/node.exe"):
                        with z.open(install + executable) as stream:
                            full["runtimeSha256"][executable] = digest_stream(stream)
                    pinned = git("show", f"{COMMIT}:dist/shell/windows-protected-process-node.js")
                    assert full["runtimeSha256"]["resources/node/node.exe"].encode() in pinned
                    extras["runtimeSha256"] = full["runtimeSha256"]
                    extras["peripheralWindowsScripts"] = support
                else:
                    assert_same_files(support, full["support"], "Windows support/fixture scripts outside dist")
                    extras.update(overlay_identities(z, install, app, full))
            assert_same_files(scripts, expected, label)
        platforms[label] = {"asset": asset, "sha256": checksum, "scripts": len(scripts),
                            "windowsHelperFilesCarried": native, **extras}
    output = {"result": "pass", "tag": TAG, "commit": COMMIT, "release": release["html_url"],
              "scope": "all application dist .js, .cjs and .mjs, including platform adapters",
              "scriptCount": len(expected), "extensionCounts": Counter(PurePosixPath(name).suffix for name in expected),
              "npmCandidate": {"sha256": NPM_SHA, "scripts": len(npm)},
              "publicAssets": platforms, "perFileSha256": expected,
              "since065": {"added": sorted(expected.keys() - previous.keys()),
                           "removed": sorted(previous.keys() - expected.keys()),
                           "changed": sorted(path for path in previous.keys() & expected.keys()
                                             if previous[path] != expected[path])}}
    args.output.write_text(json.dumps(output, ensure_ascii=False, indent=2) + "\n")
    print(f"{TAG} {COMMIT}: {len(expected)} application JS/CJS/MJS files match across all six sources.")


if __name__ == "__main__":
    main()
