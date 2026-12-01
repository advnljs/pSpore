import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readFile, realpath } from "node:fs/promises";
import { basename, join, relative } from "node:path";

import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

import { isCustomHeaderName, PROVIDER_OPTIONS, type ProviderOption } from "./llm-settings.js";

const MAX_MODELS_FILE_BYTES = 1_048_576;
const MAX_CREDENTIAL_BYTES = 16_384 * 4;
const MANAGED_REFERENCE = "${PSPORE_MANAGED_CREDENTIAL}:";

export interface ModelsFile {
  providers: Record<string, unknown>;
}

export function apiKeyCredentialPath(root: string, provider: ProviderOption): string {
  return join(root, `${provider}.api-key`);
}

export function cookieCredentialPath(root: string, provider: ProviderOption): string {
  return join(root, `${provider}.cookie`);
}

export function headerCredentialPath(root: string, provider: ProviderOption, name: string): string {
  if (!isCustomHeaderName(name)) throw new Error("Invalid managed credential header name");
  return join(root, `${provider}.header-${name.toLowerCase()}`);
}

export function credentialReference(path: string, platform = process.platform): string {
  return platform === "win32" ? `${MANAGED_REFERENCE}${basename(path)}` : legacyCredentialCommand(path);
}

export function isManagedCredentialReference(value: unknown, path: string, platform = process.platform): boolean {
  if (typeof value !== "string") return false;
  if (value === `${MANAGED_REFERENCE}${basename(path)}`) return true;
  const legacy = legacyCredentialCommand(path);
  return platform === "win32" ? value.toLowerCase() === legacy.toLowerCase() : value === legacy;
}

function legacyCredentialCommand(path: string): string {
  return `!cat -- '${path.replaceAll("'", `'"'"'`)}'`;
}

export async function readModelsFile(path: string, allowPiSyntax = false): Promise<ModelsFile> {
  let source: string;
  try {
    source = await readFile(path, "utf8");
  } catch (error) {
    if (isMissing(error)) return { providers: {} };
    throw error;
  }
  if (Buffer.byteLength(source, "utf8") > MAX_MODELS_FILE_BYTES) throw new Error("models.json is too large to edit safely from pSpore settings");
  // Match the Pi SDK's reader for manually maintained catalogs with line
  // comments or trailing commas, without changing the settings save format.
  const json = allowPiSyntax
    ? source
      .replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*/g, (token) => token.startsWith("/") ? "" : token)
      .replace(/"(?:\\.|[^"\\])*"|,(\s*[}\]])/g, (token, closing: string | undefined) => closing ?? token)
    : source;
  const parsed: unknown = JSON.parse(json);
  const root = modelConfigRecord(parsed);
  const providers = modelConfigRecord(root?.["providers"]);
  if (!root || !providers) {
    if (allowPiSyntax) return { providers: {} };
    throw new Error("models.json must contain a providers object");
  }
  return { ...root, providers };
}

export function modelConfigRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export async function createPsporeModelRuntime(
  agentDir: string,
  credentialsDir: string,
  platform = process.platform,
): Promise<ModelRuntime> {
  const modelsPath = join(agentDir, "models.json");
  const { ModelRuntime: PiModelRuntime } = await import("@earendil-works/pi-coding-agent");
  const runtime = await PiModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath, refreshOnCreate: false });
  if (platform !== "win32") return runtime;
  let providers: ModelsFile["providers"];
  try {
    ({ providers } = await readModelsFile(modelsPath, true));
  } catch (error) {
    // Pi already records invalid JSON as a catalog diagnostic.
    if (runtime.getError() && error instanceof SyntaxError) return runtime;
    throw error;
  }
  // Missing files stay unresolvable in the SDK, including old Windows catalog
  // entries whose on-disk value would otherwise invoke a shell.
  const missingReference = `\${PSPORE_MISSING_CREDENTIAL_${randomUUID().replaceAll("-", "")}}`;
  for (const provider of PROVIDER_OPTIONS) {
    const config = modelConfigRecord(providers[provider]);
    if (!config) continue;
    const resolve = async (reference: unknown, path: string) => {
      if (!isManagedCredentialReference(reference, path, platform)) return undefined;
      const value = await readManagedCredential(credentialsDir, path);
      return value === undefined ? missingReference : escapePiConfigValue(value);
    };
    const apiKey = await resolve(config["apiKey"], apiKeyCredentialPath(credentialsDir, provider));
    const headers: Record<string, string> = {};
    for (const [name, reference] of Object.entries(modelConfigRecord(config["headers"]) ?? {})) {
      if (!isCustomHeaderName(name)) continue;
      const path = name.toLowerCase() === "cookie"
        ? cookieCredentialPath(credentialsDir, provider)
        : headerCredentialPath(credentialsDir, provider, name);
      const value = await resolve(reference, path);
      if (value !== undefined) headers[name] = value;
    }
    if (apiKey !== undefined || Object.keys(headers).length > 0) {
      runtime.registerProvider(provider, {
        ...(apiKey === undefined ? {} : { apiKey }),
        ...(Object.keys(headers).length === 0 ? {} : { headers }),
      });
    }
  }
  return runtime;
}

export async function readManagedCredential(directory: string, path: string): Promise<string | undefined> {
  const metadata = await lstat(path).catch((error: unknown) => {
    if (isMissing(error)) return undefined;
    throw error;
  });
  if (!metadata) return undefined;
  const canonical = await realpath(path);
  const root = await realpath(directory);
  if (!metadata.isFile() || metadata.nlink !== 1 || relative(join(root, basename(path)), canonical) !== "") {
    throw new Error(`Managed credential must be a regular file in the private credentials directory: ${basename(path)}`);
  }
  const flags = process.platform === "win32" ? constants.O_RDONLY : constants.O_RDONLY | constants.O_NOFOLLOW;
  const handle = await open(canonical, flags);
  try {
    const current = await handle.stat();
    if (!current.isFile() || current.nlink !== 1 || current.size > MAX_CREDENTIAL_BYTES) {
      throw new Error(`Invalid managed credential file: ${basename(path)}`);
    }
    const buffer = Buffer.allocUnsafe(current.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset > current.size) throw new Error(`Managed credential changed while being read: ${basename(path)}`);
    const value = buffer.subarray(0, offset).toString("utf8").trim();
    if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error(`Invalid managed credential contents: ${basename(path)}`);
    return value || undefined;
  } finally {
    await handle.close();
  }
}

function escapePiConfigValue(value: string): string {
  // Pi interprets a leading ! as a command and parses $ templates.
  const escaped = value.replaceAll("$", () => "$$");
  return escaped.startsWith("!") ? `$${escaped}` : escaped;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
