import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** Returns only the checked, reproducible assets that both release formats ship. */
export async function readPrivateStorageAssets(location) {
  const names = ["asset.json", "PsporePrivateStorage.c", "PsporePrivateStorage.exe"];
  const [manifestFile, sourceFile, executable] = await Promise.all(names.map((name) => readFile(join(location, name))));
  const lf = (file) => Buffer.from(file.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
  const description = lf(manifestFile);
  const source = lf(sourceFile);
  const manifest = JSON.parse(description.toString("utf8"));
  const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");
  if (source.length === 0 || sha256(source) !== manifest.sourceSha256) {
    throw new Error("Windows private storage helper source digest does not match its manifest.");
  }
  if (executable.length !== manifest.size || sha256(executable) !== manifest.sha256) {
    throw new Error("Windows private storage executable does not match its manifest.");
  }
  validateNativePe(executable);
  return [[names[0], description], [names[1], source], [names[2], executable]];
}

function validateNativePe(executable) {
  const offset = executable.length >= 64 ? executable.readUInt32LE(0x3c) : 0;
  const optional = offset + 24;
  if (executable.subarray(0, 2).toString("ascii") !== "MZ" || offset < 64 || optional > executable.length ||
      !executable.subarray(offset, offset + 6).equals(Buffer.from([0x50, 0x45, 0, 0, 0x64, 0x86]))) {
    throw new Error("Windows private storage helper must be an AMD64 Windows PE executable.");
  }
  const optionalSize = executable.readUInt16LE(offset + 20);
  const characteristics = executable.readUInt16LE(offset + 22);
  if ((characteristics & 0x2002) !== 0x0002 || optionalSize < 112 || optional + optionalSize > executable.length ||
      executable.readUInt16LE(optional) !== 0x20b) {
    throw new Error("Windows private storage helper must have a valid executable PE32+ header.");
  }

  // The PE32+ optional header ends with 8-byte data directories. Index 14 is the CLR header.
  const directoryCount = executable.readUInt32LE(optional + 108);
  if (112 + directoryCount * 8 > optionalSize) {
    throw new Error("Windows private storage helper has invalid PE data directories.");
  }
  if (directoryCount > 14 && executable.readBigUInt64LE(optional + 112 + 14 * 8) !== 0n) {
    throw new Error("Windows private storage helper must have no CLR header.");
  }
}
