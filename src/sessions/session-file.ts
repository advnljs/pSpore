import { constants, type BigIntStats } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

export interface ResolveSessionFileOptions {
  root?: string;
  allowMissing?: boolean;
}

/**
 * Canonicalize a Pi JSONL session path without requiring the leaf file to
 * exist. Pi intentionally defers creating a new file until persistence starts,
 * so callers may validate the existing canonical parent first and materialize
 * the leaf afterwards.
 */
export async function resolveSessionFile(
  path: string,
  options: ResolveSessionFileOptions = {},
): Promise<string> {
  const requested = resolve(path);
  if (!requested.endsWith(".jsonl")) throw invalidSessionFile(path);
  const root = options.root === undefined ? undefined : await realpath(options.root);
  let canonical: string;
  try {
    canonical = await realpath(requested);
  } catch (error) {
    if (!options.allowMissing || !isNodeError(error) || error.code !== "ENOENT") throw error;
    const parent = await realpath(dirname(requested));
    assertInsideRoot(parent, root, path);
    canonical = join(parent, basename(requested));
    return canonical;
  }
  assertInsideRoot(canonical, root, path);
  if (!canonical.endsWith(".jsonl")) throw invalidSessionFile(path);
  const info = await stat(canonical);
  if (!info.isFile()) throw new Error(`Session file is not a regular file: ${path}`);
  return canonical;
}

/**
 * Separate the next record from an unterminated tail in an already loaded Pi
 * session. Pi can read a valid final record without LF and skips malformed
 * records, but its next append does not insert a separator before the record.
 */
export async function ensureSessionAppendBoundary(path: string, root: string): Promise<void> {
  const canonical = await resolveSessionFile(path, { allowMissing: true });
  if (!isInsideRoot(canonical, await realpath(root))) return;

  const noFollow = constants.O_NOFOLLOW ?? 0;
  const reader = await open(canonical, constants.O_RDONLY | noFollow).catch((error: unknown) => {
    if (isNodeError(error) && error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!reader) return;

  let inspected: BigIntStats;
  try {
    inspected = await reader.stat({ bigint: true });
    if (inspected.size === 0n) return;
    const lastByte = Buffer.alloc(1);
    const { bytesRead } = await reader.read(lastByte, 0, 1, inspected.size - 1n);
    if (bytesRead !== 1) throw new Error(`Session file changed while checking its tail: ${path}`);
    if (lastByte[0] === 0x0a) return;
  } finally {
    await reader.close();
  }

  const writer = await open(canonical, constants.O_WRONLY | constants.O_APPEND | noFollow);
  try {
    const current = await writer.stat({ bigint: true });
    if (current.dev !== inspected.dev || current.ino !== inspected.ino || current.size !== inspected.size) {
      throw new Error(`Session file changed before its tail could be repaired: ${path}`);
    }
    const { bytesWritten } = await writer.write("\n");
    if (bytesWritten !== 1) throw new Error(`Could not complete the session append boundary: ${path}`);
  } finally {
    await writer.close();
  }
}

function isInsideRoot(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function assertInsideRoot(path: string, root: string | undefined, input: string): void {
  if (root !== undefined && !isInsideRoot(path, root)) throw invalidSessionFile(input);
}

function invalidSessionFile(path: string): Error {
  return new Error(`Session file must be a JSONL file inside the session root: ${path}`);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
