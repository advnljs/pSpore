import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
export const SEA_DAEMON_BUILD_ASSET = "pspore-daemon-build-id";
/** Fingerprint the same compiled files shipped in the npm and desktop packages. */
export async function javascriptDaemonBuildId(dist) {
    try {
        const modules = (await readdir(dist, { recursive: true }))
            .filter((path) => !path.startsWith("bundled-skills/") && /\.(?:js|cjs)$/.test(path)).sort();
        // version.js is part of the identity. Source maps, documents and
        // platform-native helpers can differ between installations.
        if (!modules.includes("version.js") || !modules.includes("daemon/daemon.js"))
            return undefined;
        const digest = createHash("sha256");
        for (const path of modules) {
            const bytes = await readFile(join(dist, path));
            digest.update(JSON.stringify([path, bytes.length])).update(bytes);
        }
        return digest.digest("hex");
    }
    catch {
        // An incomplete or unreadable installation cannot prove its build identity.
        return undefined;
    }
}
//# sourceMappingURL=daemon-build-id.js.map