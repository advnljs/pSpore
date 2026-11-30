import { access, constants, stat } from "node:fs/promises";
import { join } from "node:path";
/** Path of the indexing binary shipped inside a bundled skill directory. */
export function bundledIndexerPath(skillPath) {
    return join(skillPath, "bin", process.platform === "win32" ? "aegis-search.exe" : "aegis-search");
}
/** A mounted directory or an unexecutable placeholder is not an installed helper. */
export async function indexerExecutableAvailable(binaryPath) {
    try {
        if (!(await stat(binaryPath)).isFile())
            return false;
        await access(binaryPath, constants.X_OK);
        return true;
    }
    catch {
        return false;
    }
}
//# sourceMappingURL=indexer-capability.js.map