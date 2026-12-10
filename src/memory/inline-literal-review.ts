import { lstat, readdir, stat } from "node:fs/promises";
import { join } from "node:path";

import type { PsporePaths } from "../storage/home.js";

export type InlineLiteralPreview = {
  callId: string;
  source: string;
  text: string;
  check(): Promise<void>;
  discard(): void;
};

export type InlineLiteralReviewAccess = {
  canRead(): Promise<boolean>;
  generation(provider: string): Promise<string>;
  offer(preview: InlineLiteralPreview): void;
};

export async function modelConfigurationIdentity(paths: PsporePaths, provider: string): Promise<string> {
  // The configured provider and runtime remain in charge of authentication.
  // Observe only metadata for files that can change the managed configuration.
  const credentials = await readdir(paths.credentials).catch((error: unknown) => {
    if (isMissing(error)) return [];
    throw error;
  });
  const files = [paths.config, join(paths.agentDir, "models.json"), join(paths.agentDir, "auth.json"), paths.credentials,
    ...credentials.filter((name) => name.startsWith(provider + ".")).sort().map((name) => join(paths.credentials, name))];
  return JSON.stringify(await Promise.all(files.map(async (file) => {
    const link = await lstat(file, { bigint: true }).catch((error: unknown) => {
      if (isMissing(error)) return undefined;
      throw error;
    });
    const target = link?.isSymbolicLink() ? await stat(file, { bigint: true }) : undefined;
    return [link, target].map((item) => item ? [item.dev, item.ino, item.size, item.mtimeNs, item.ctimeNs].map(String) : null);
  })));
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
