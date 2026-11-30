import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** Returns only the checked, reproducible assets that both release formats ship. */
export async function readPrivateStorageAssets(location) {
  const names = ["asset.json", "PsporePrivateStorage.cs", "PsporePrivateStorage.exe"];
  const [manifestFile, sourceFile, executable] = await Promise.all(names.map((name) => readFile(join(location, name))));
  const lf = (file) => Buffer.from(file.toString("utf8").replaceAll("\r\n", "\n"));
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
  const offset = executable.length >= 64 ? executable.readUInt32LE(0x3c) : 0;
  if (executable.subarray(0, 2).toString("ascii") !== "MZ" ||
      !executable.subarray(offset, offset + 6).equals(Buffer.from([0x50, 0x45, 0, 0, 0x64, 0x86]))) {
    throw new Error("Windows private storage helper must be an AMD64 Windows PE executable.");
  }
  return [[names[0], description], [names[1], source], [names[2], executable]];
}
