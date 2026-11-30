"""Reproduce and verify the shipped native Windows storage helper."""

import argparse
from hashlib import sha256
import json
from pathlib import Path
from platform import machine, system
import shutil
import struct
import subprocess
from tempfile import TemporaryDirectory


ASSET_ROOT = Path(__file__).resolve().parents[2] / "src" / "platform" / "private-storage"
HELPER = "PsporePrivateStorage"
ZIG_VERSION = "0.15.2"
# Published by https://ziglang.org/download/index.json for this Zig release.
ZIG_RELEASES = {
    ("Darwin", "arm64"): ("aarch64-macos", "3cc2bab367e185cdfb27501c4b30b1b0653c28d9f73df8dc91488e66ece5fa6b"),
    ("Linux", "aarch64"): ("aarch64-linux", "958ed7d1e00d0ea76590d27666efbf7a932281b3d7ba0c6b01b0ff26498f667f"),
    ("Linux", "x86_64"): ("x86_64-linux", "02aa270f183da276e5b5920b1dac44a63f1a49e55050ebde3aecc9eb82f93239"),
}


def prepare_toolchain(work, cached_archive):
    release = ZIG_RELEASES.get((system(), machine()))
    if release is None:
        raise RuntimeError("Rebuild on macOS ARM64 or Linux x64/ARM64")
    host, checksum = release
    toolchain = f"zig-{host}-{ZIG_VERSION}"
    archive = work / (toolchain + ".tar.xz")
    if cached_archive is None:
        url = f"https://ziglang.org/download/{ZIG_VERSION}/{archive.name}"
        subprocess.run([
            "curl", "--proto", "=https", "--proto-redir", "=https", "--tlsv1.2",
            "-fLsS", "--max-time", "150", "-o", str(archive), url,
        ], check=True)
    else:
        shutil.copyfile(cached_archive, archive)

    digest = sha256()
    with archive.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    if digest.hexdigest() != checksum:
        raise RuntimeError("Published Zig checksum does not match " + archive.name)

    subprocess.run(["tar", "-xJf", str(archive), "-C", str(work)], check=True)
    compiler = work / toolchain / "zig"
    if subprocess.check_output([str(compiler), "version"], text=True).strip() != ZIG_VERSION:
        raise RuntimeError("Extracted Zig version does not match the pinned release")
    return compiler


def validate_executable(data):
    if len(data) < 64 or data[:2] != b"MZ":
        raise RuntimeError("Invalid DOS executable header")
    offset, = struct.unpack_from("<I", data, 0x3c)
    optional = offset + 24
    if offset < 64 or optional > len(data) or data[offset:offset + 6] != b"PE\0\0\x64\x86":
        raise RuntimeError("Expected an AMD64 Windows PE")
    optional_size, characteristics = struct.unpack_from("<HH", data, offset + 20)
    if characteristics & 0x2002 != 0x0002 or optional_size < 112 or optional + optional_size > len(data):
        raise RuntimeError("Invalid executable header")
    if struct.unpack_from("<H", data, optional)[0] != 0x20b:
        raise RuntimeError("Expected a PE32+ optional header")

    # The PE32+ optional header ends with 8-byte data directories. Index 14 is the CLR header.
    directory_count, = struct.unpack_from("<I", data, optional + 108)
    if 112 + directory_count * 8 > optional_size:
        raise RuntimeError("PE data directories exceed the optional header")
    if directory_count > 14 and struct.unpack_from("<Q", data, optional + 112 + 14 * 8)[0]:
        raise RuntimeError("The native helper must have no CLR header")


def build(work, compiler, name, source_content):
    target = work / name
    target.mkdir(mode=0o700)
    source = target / (HELPER + ".c")
    source.write_bytes(source_content)
    executable = target / (HELPER + ".exe")
    subprocess.run([
        str(compiler), "cc", "-target", "x86_64-windows-gnu", "-march=x86_64", "-std=c11", "-Oz",
        "-Wall", "-Wextra", "-Wpedantic", "-Werror", "-fstack-protector-strong",
        f"-ffile-prefix-map={target}=/pspore/private-storage", "-s", "-o", str(executable),
        str(source), "-ladvapi32",
    ], cwd=target, check=True, env={
        "LC_ALL": "C",
        "TMPDIR": str(target),
        "ZIG_GLOBAL_CACHE_DIR": str(work / "zig-cache"),
        "ZIG_LOCAL_CACHE_DIR": str(target / "zig-cache"),
    })
    data = executable.read_bytes()
    validate_executable(data)
    return data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, help="candidate directory instead of verifying the checked-in asset")
    parser.add_argument("--toolchain-archive", type=Path, help="local copy of the pinned official Zig archive")
    options = parser.parse_args()
    source_content = (ASSET_ROOT / (HELPER + ".c")).read_bytes().replace(b"\r\n", b"\n")
    with TemporaryDirectory(prefix="pspore-acl-rebuild-") as temporary:
        work = Path(temporary).resolve()
        compiler = prepare_toolchain(work, options.toolchain_archive)
        first = build(work, compiler, "one", source_content)
        second = build(work, compiler, "two", source_content)
        if first != second:
            raise RuntimeError("Two builds of the same source produced different PE bytes")
        manifest = {
            "size": len(first),
            "sha256": sha256(first).hexdigest(),
            "sourceSha256": sha256(source_content).hexdigest(),
        }
        output = options.output or ASSET_ROOT
        artifact = output / (HELPER + ".exe")
        manifest_path = output / "asset.json"
        if options.output:
            output.mkdir(mode=0o700, parents=True, exist_ok=True)
            artifact.write_bytes(first)
            manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf8")
        elif artifact.read_bytes() != first or json.loads(manifest_path.read_text(encoding="utf8")) != manifest:
            raise RuntimeError("The shipped helper or manifest differs from the reproducible build")
        print(str(artifact), manifest["size"], manifest["sha256"])


if __name__ == "__main__":
    main()
