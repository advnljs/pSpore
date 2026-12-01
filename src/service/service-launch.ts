import { access } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { SystemServiceLaunchSpec } from "./system-service.js";

export interface ServiceRuntimeIdentity {
  execPath: string;
  argvEntry?: string;
  moduleUrl: string;
  electron?: boolean;
  resourcesPath?: string;
}

/** Build a stable service command for npm, source builds, SEA, or Electron packages. */
export async function serviceLaunchSpec(
  home: string,
  workspace: string,
  identity: ServiceRuntimeIdentity,
): Promise<SystemServiceLaunchSpec> {
  const executable = resolve(identity.execPath);
  // The packaged CLI runs under Electron-as-Node and retains Electron's
  // runtime version. Derive the service flag from that runtime identity.
  const electron = identity.electron ?? (process.versions.electron !== undefined);
  if (electron) {
    const cliEntry = fileURLToPath(new URL("../cli/main.js", identity.moduleUrl));
    await requireReadableEntry(cliEntry);
    const bundledNode = process.platform === "win32" && identity.resourcesPath
      ? resolve(identity.resourcesPath, "node", "node.exe") : undefined;
    if (bundledNode) await access(bundledNode);
    return {
      executable: bundledNode ?? executable,
      args: [cliEntry, "--home", resolve(home), "daemon"],
      workingDirectory: resolve(workspace),
      ...(bundledNode ? {} : { environment: { ELECTRON_RUN_AS_NODE: "1" } }),
    };
  }

  if (isSingleExecutableRuntime(identity.argvEntry, executable, identity.moduleUrl)) {
    return {
      executable,
      args: ["--home", resolve(home), "daemon"],
      workingDirectory: resolve(workspace),
    };
  }

  const cliEntry = await compiledCliEntry(identity.moduleUrl);
  return {
    executable,
    args: [cliEntry, "--home", resolve(home), "daemon"],
    workingDirectory: resolve(workspace),
  };
}

async function compiledCliEntry(moduleUrl: string): Promise<string> {
  const current = fileURLToPath(moduleUrl);
  if (current.endsWith(".js")) {
    await requireReadableEntry(current);
    return current;
  }
  const built = resolve(dirname(current), "../../dist/cli/main.js");
  await requireReadableEntry(built);
  return built;
}

async function requireReadableEntry(path: string): Promise<void> {
  try {
    await access(path);
  } catch {
    throw new Error(`The system service entry is not built at ${path}; run \`npm run build\` first`);
  }
}

function isSingleExecutableRuntime(argvEntry: string | undefined, executable: string, moduleUrl: string): boolean {
  if (fileURLToPath(moduleUrl) === executable) return true;
  if (!argvEntry) return false;
  return resolve(argvEntry) === executable;
}

/** Only the console runtime inside our portable layout may dispatch to its sibling GUI. */
export function portableWindowsDesktop(moduleUrl: string, execPath: string): string | undefined {
  if (process.platform !== "win32") return undefined;
  const resources = fileURLToPath(new URL("../../../", moduleUrl));
  const node = resolve(resources, "node", "node.exe");
  return resolve(execPath).toLowerCase() === node.toLowerCase() ? resolve(resources, "..", "pSpore.exe") : undefined;
}
