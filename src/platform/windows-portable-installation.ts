import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import { atomicWriteJson } from "../storage/atomic.js";

export async function rememberPortableInstallation(localAppData: string, path: string): Promise<void> {
  const key = createHash("sha256").update(path.toLowerCase()).digest("hex");
  const directory = join(localAppData, "pSpore", "PortableInstallations");
  const file = join(directory, key + ".json");
  try {
    const previous: unknown = JSON.parse(await readFile(file, "utf8"));
    if (previous && typeof previous === "object" && "path" in previous && previous.path === path) return;
  } catch (error) {
    if (!(error instanceof SyntaxError || (error instanceof Error && "code" in error && error.code === "ENOENT"))) throw error;
  }
  await mkdir(directory, { recursive: true });
  await atomicWriteJson(file, { path });
}
