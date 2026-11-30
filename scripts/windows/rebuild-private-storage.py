"""Reproduce and verify the shipped Windows storage helper in a private directory."""

import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256, sha512
import json
import os
from pathlib import Path
from platform import machine, system
import struct
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile


ASSET_ROOT = Path(__file__).resolve().parents[2] / "src" / "platform" / "private-storage"
RUNTIME_VERSION = "8.0.34"
RUNTIME_HASH = {
    ("Darwin", "arm64"): ("osx-arm64", "7f0eef5544daafc6e7674f86b2ac5291f59f1a060e5540c74be5f7fe8e76654297e8164e6cdc98e0c7a6bb76d9577578ec5452667077515380e5d45d9214d9d1"),
    ("Linux", "aarch64"): ("linux-arm64", "55a87aaf098481bc73082422a6bbbea0f796347076cfb74c8992685cb75d9a1d334313c9b013d726886086c22be11a234596edc43ecbb5057f585042acbc621d"),
    ("Linux", "x86_64"): ("linux-x64", "3949c533b04b0f2b8ed7f6a595409806857891de07eca5ff2795c3ffecc5c373c8977ce296ea1124cef0890f8afeb3365a3bb8514d11a91ba79adb5c47c27ddb"),
}
NUGET_PINS = {
    "compiler": ("microsoft.net.compilers.toolset", "4.11.0", "ryblKybx5/A7ttO9vJGYFORbwuDTN9jhY83bgnQ8P97vsSNjwU9LrQKE0NSqcjWX6joJySPlZuoDW5LXip9CAw=="),
    "framework": ("microsoft.netframework.referenceassemblies.net48", "1.0.3", "XWKgyeNadNcTQaIVvQB8BrdCNrEar6fo/de1OdQRZ9HFy0jcBSaM8IV5q64ZampsSnC8AlTsACaGZUuoFw41RA=="),
}
ASSEMBLY = "PsporePrivateStorage"
REFERENCE_NAMES = ("mscorlib.dll", "System.dll", "System.Core.dll")


def retrieve(path, url, checksum):
    subprocess.run(
        ["curl", "--proto", "=https", "--tlsv1.2", "-fLsS", "--max-time", "150", "-o", str(path), url],
        check=True,
    )
    with path.open("rb") as stream:
        digest = sha512()
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    if digest.hexdigest() != checksum:
        raise RuntimeError("Published checksum does not match " + path.name)


def retrieve_nuget(path, pin):
    package, version, checksum = pin
    url = ("https://api.nuget.org/v3-flatcontainer/" + package + "/" + version + "/"
           + package + "." + version + ".nupkg")
    retrieve(path, url, base64.b64decode(checksum).hex())


def validate_executable(data):
    if data[:2] != b"MZ" or len(data) < 64:
        raise RuntimeError("Invalid DOS executable header")
    offset, = struct.unpack_from("<I", data, 0x3c)
    if data[offset:offset + 6] != b"PE\0\0\x64\x86":
        raise RuntimeError("Expected an AMD64 Windows PE")


def build(work, runtime, compiler, references, name, source_content):
    target = work / name
    target.mkdir(mode=0o700)
    source = target / (ASSEMBLY + ".cs")
    source.write_bytes(source_content)
    executable = target / (ASSEMBLY + ".exe")
    subprocess.run([
        str(runtime / "dotnet"), str(compiler),
        "/nologo", "/noconfig", "/nostdlib+", "/langversion:5", "/warnaserror+",
        "/target:exe", "/platform:x64", "/optimize+", "/debug-", "/deterministic+",
        "/pathmap:" + str(target) + "=/pspore/private-storage",
        "/out:" + str(executable),
        *("/reference:" + str(references / reference) for reference in REFERENCE_NAMES),
        str(source),
    ], cwd=target, check=True, env={
        **os.environ, "DOTNET_CLI_HOME": str(work), "DOTNET_CLI_TELEMETRY_OPTOUT": "1",
        "DOTNET_MULTILEVEL_LOOKUP": "0", "DOTNET_SKIP_FIRST_TIME_EXPERIENCE": "1",
        "TMPDIR": str(work), "DOTNET_SYSTEM_GLOBALIZATION_INVARIANT": "1",
    })
    data = executable.read_bytes()
    validate_executable(data)
    return data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, help="candidate output directory instead of verifying the checked-in asset")
    options = parser.parse_args()
    source_content = (ASSET_ROOT / (ASSEMBLY + ".cs")).read_bytes().replace(b"\r\n", b"\n")
    runtime_pin = RUNTIME_HASH.get((system(), machine()))
    if runtime_pin is None:
        raise RuntimeError("Rebuild on macOS ARM64 or Linux x64/ARM64")
    rid, runtime_sha512 = runtime_pin
    runtime_url = ("https://builds.dotnet.microsoft.com/dotnet/Runtime/" + RUNTIME_VERSION
                   + "/dotnet-runtime-" + RUNTIME_VERSION + "-" + rid + ".tar.gz")
    with TemporaryDirectory(prefix="pspore-acl-rebuild-") as temporary:
        work = Path(temporary)
        runtime_tar = work / "dotnet.tar.gz"
        compiler_package = work / "compiler.nupkg"
        framework_package = work / "framework.nupkg"
        with ThreadPoolExecutor(max_workers=3) as downloads:
            tasks = [
                downloads.submit(retrieve, runtime_tar, runtime_url, runtime_sha512),
                downloads.submit(retrieve_nuget, compiler_package, NUGET_PINS["compiler"]),
                downloads.submit(retrieve_nuget, framework_package, NUGET_PINS["framework"]),
            ]
            for task in tasks:
                task.result()

        runtime = work / "runtime"
        runtime.mkdir(mode=0o700)
        subprocess.run(["tar", "-xzf", str(runtime_tar), "-C", str(runtime)], check=True)
        with ZipFile(compiler_package) as archive:
            archive.extractall(work, [item for item in archive.namelist() if item.startswith("tasks/netcore/bincore/")])
        compiler = work / "tasks" / "netcore" / "bincore" / "csc.dll"
        with ZipFile(framework_package) as archive:
            prefix = "build/.NETFramework/v4.8/"
            archive.extractall(work, [prefix + name for name in REFERENCE_NAMES])
        references = work / prefix
        first = build(work, runtime, compiler, references, "one", source_content)
        second = build(work, runtime, compiler, references, "two", source_content)
        if first != second:
            raise RuntimeError("Two builds of the same source produced different PE bytes")
        manifest = {
            "size": len(first),
            "sha256": sha256(first).hexdigest(),
            "sourceSha256": sha256(source_content).hexdigest(),
        }
        output = options.output or ASSET_ROOT
        artifact = output / (ASSEMBLY + ".exe")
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
