"""Replace just the renderer member of the verified official ASAR for hosted QA."""

import hashlib
import json
import shutil
import struct
import subprocess
import sys
import tempfile
from pathlib import Path


archive, patch, evidence = map(Path, sys.argv[1:])
member = "dist/desktop/renderer/renderer.js"
stock_sha = "b4494d067fb21d9d66f68c2883c66e44d55a337a12beb72427f27268498e5845"
candidate_sha = "3f2a7a71ac80384289b037345c343e10a1b79242f0d1656929d97d83c8c05925"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def get_header(stream):
    size_pickled, header_length, payload_length, json_length = struct.unpack("<4I", stream.read(16))
    assert size_pickled == 4 and header_length == payload_length + 4
    assert ((json_length + 3) // 4) * 4 + 8 == header_length
    return json.loads(stream.read(json_length)), header_length + 8


def get_entry(header, path):
    for part in path.split("/"):
        header = header["files"][part]
    return header


def read_entry(stream, data_at, entry):
    assert "link" not in entry and not entry.get("unpacked", False)
    stream.seek(data_at + int(entry["offset"]))
    data = stream.read(entry["size"])
    assert len(data) == entry["size"]
    return data


with archive.open("rb") as asset:
    stock_archive_sha = hashlib.file_digest(asset, "sha256").hexdigest()
new_archive = archive.with_suffix(".qa-tmp")
with archive.open("rb") as source:
    header, data_at = get_header(source)
    entry = get_entry(header, member)
    released = read_entry(source, data_at, entry)
    assert digest(released) == stock_sha == entry["integrity"]["hash"]
    with tempfile.TemporaryDirectory() as temporary:
        compiled = Path(temporary) / "renderer.js"
        compiled.write_bytes(released)
        subprocess.run(["patch", "--batch", "--fuzz=0", str(compiled), str(patch)], check=True)
        replacement = compiled.read_bytes()
    assert digest(replacement) == candidate_sha
    unchanged_payload_length = archive.stat().st_size - data_at
    assert entry["integrity"]["algorithm"] == "SHA256"
    size = entry["integrity"]["blockSize"]
    entry.update({"offset": str(unchanged_payload_length), "size": len(replacement)})
    entry["integrity"].update({"hash": candidate_sha, "blocks": [digest(replacement[p:p + size]) for p in range(0, len(replacement), size)]})
    serialized = json.dumps(header, ensure_ascii=False, separators=(",", ":")).encode()
    padding = b"\x00" * ((-len(serialized)) % 4)
    header_length = 8 + len(serialized) + len(padding)
    with new_archive.open("wb") as target:
        target.write(struct.pack("<4I", 4, header_length, header_length - 4, len(serialized)))
        target.write(serialized + padding)
        source.seek(data_at)
        shutil.copyfileobj(source, target)
        target.write(replacement)

with archive.open("rb") as source, new_archive.open("rb") as target:
    before, original_data_at = get_header(source)
    after, modified_data_at = get_header(target)
    patched_entry = get_entry(after, member)
    assert read_entry(target, modified_data_at, patched_entry) == replacement
    patched_entry.clear()
    patched_entry.update(get_entry(before, member))
    assert before == after
    source.seek(original_data_at)
    target.seek(modified_data_at)
    remaining = unchanged_payload_length
    while remaining:
        chunk_size = min(remaining, 1024 * 1024)
        assert source.read(chunk_size) == target.read(chunk_size)
        remaining -= chunk_size
    assert target.read() == replacement

new_archive.replace(archive)
with archive.open("rb") as asset:
    final_sha = hashlib.file_digest(asset, "sha256").hexdigest()
evidence.write_text(json.dumps({
    "changedLogicalMembers": [member], "otherHeaderEntriesAndOriginalPayloadByteIdentical": True,
    "officialRendererSha256": stock_sha, "candidateRendererSha256": candidate_sha,
    "officialAsarSha256": stock_archive_sha, "candidateAsarSha256": final_sha,
}, indent=2) + "\n")
