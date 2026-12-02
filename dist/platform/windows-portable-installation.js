import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicWriteJson } from "../storage/atomic.js";
export async function rememberPortableInstallation(localAppData, path) {
    const key = createHash("sha256").update(path.toLowerCase()).digest("hex");
    const directory = join(localAppData, "pSpore", "PortableInstallations");
    const file = join(directory, key + ".json");
    try {
        const previous = JSON.parse(await readFile(file, "utf8"));
        if (previous && typeof previous === "object" && "path" in previous && previous.path === path)
            return;
    }
    catch (error) {
        if (!(error instanceof SyntaxError || (error instanceof Error && "code" in error && error.code === "ENOENT")))
            throw error;
    }
    await mkdir(directory, { recursive: true });
    await atomicWriteJson(file, { path });
}
//# sourceMappingURL=windows-portable-installation.js.map