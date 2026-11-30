import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import helperAsset from "./private-storage/asset.json" with { type: "json" };

const runFile = promisify(execFile);
// A cold .NET process can take more than 30 seconds while the desktop and Agent start together.
// Callers with a shorter deadline still cancel this process through their own signal.
export const windowsStorageVerificationTimeoutMs = 90_000;
const HELPER_ERROR_MARKER = "PSPORE_STORAGE_ERROR:";

type StorageVerification = "prepare" | "directory" | "file" | "file-destination";

export async function prepareWindowsPrivateHome(home: string): Promise<void> {
  await verifyWindowsStorage("prepare", home);
}

export async function assertWindowsPrivateDirectory(path: string, signal?: AbortSignal): Promise<void> {
  await verifyWindowsStorage("directory", path, signal);
}

export async function assertWindowsPrivateFile(path: string, signal?: AbortSignal): Promise<void> {
  await verifyWindowsStorage("file", path, signal);
}

export async function assertWindowsPrivateFileDestination(path: string): Promise<void> {
  await verifyWindowsStorage("file-destination", path);
}

async function verifyWindowsStorage(action: StorageVerification, path: string, signal?: AbortSignal): Promise<void> {
  if (process.platform !== "win32") return;
  signal?.throwIfAborted();
  try {
    const executable = await verifiedPackagedHelper(signal);
    await runFile(executable, [], {
      cwd: dirname(executable),
      windowsHide: true,
      timeout: windowsStorageVerificationTimeoutMs,
      signal,
      env: {
        ...process.env,
        PSPORE_PRIVATE_STORAGE_PATH: resolve(path),
        PSPORE_PRIVATE_STORAGE_ACTION: action,
      },
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (action === "file" && error instanceof Error && Reflect.get(error, "code") === 3) {
      throw Object.assign(new Error(`File does not exist: ${path}`), { code: "ENOENT" });
    }
    // The manifest requires this exact executable. Missing, blocked and failed
    // helpers all fail closed without executing the operation in another host.
    throw new Error(`Cannot verify private pSpore storage at ${path}: ${helperFailure(error)}`, { cause: error });
  }
}

async function verifiedPackagedHelper(signal: AbortSignal | undefined): Promise<string> {
  const executable = fileURLToPath(new URL("./private-storage/PsporePrivateStorage.exe", import.meta.url));
  const metadata = await lstat(executable).catch((error: unknown) => {
    if (error instanceof Error && Reflect.get(error, "code") === "ENOENT") {
      throw new Error(`Required packaged Windows storage helper is missing: ${executable}`, { cause: error });
    }
    throw error;
  });
  if (!metadata.isFile() || metadata.size !== helperAsset.size) {
    throw new Error(`Invalid packaged Windows storage helper: ${executable}`);
  }
  const bytes = await readFile(executable, { signal });
  if (createHash("sha256").update(bytes).digest("hex") !== helperAsset.sha256) {
    throw new Error(`Packaged Windows storage helper failed its SHA-256 check: ${executable}`);
  }
  return executable;
}

function helperFailure(error: unknown): string {
  if (!(error instanceof Error)) return "Windows storage helper failed";
  const code: unknown = Reflect.get(error, "code");
  if (code === null && Reflect.get(error, "killed") === true && Reflect.get(error, "signal") === "SIGTERM") {
    return `Windows storage helper timed out after ${windowsStorageVerificationTimeoutMs / 1_000} seconds`;
  }
  const stderr: unknown = Reflect.get(error, "stderr");
  if (typeof stderr === "string") {
    const diagnostic = stderr.split(/\r?\n/).find((line) => line.startsWith(HELPER_ERROR_MARKER));
    if (diagnostic) return Buffer.from(diagnostic.slice(HELPER_ERROR_MARKER.length), "base64").toString("utf8");
  }
  if (typeof code === "number") return `Windows storage helper exited with status ${code}`;
  if (typeof code === "string") return `Could not access or start the Windows storage helper (${code})`;
  return error.message;
}
