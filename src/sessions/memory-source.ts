import { open, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { readOnlyOpenFlags } from "../platform/local-filesystem.js";
import { resolveSessionFile } from "./session-file.js";

const SESSION_SOURCE = /^session:([A-Za-z0-9][A-Za-z0-9._-]{0,95})(?:@([A-Za-z0-9-]{1,36}))?$/;

export function recordingSessionId(sessionId: string, entryId?: string): string | undefined {
  const anchored = entryId ? `${sessionId}@${entryId}` : sessionId;
  if (anchored.length <= 128 && SESSION_SOURCE.test(`session:${anchored}`)) return anchored;
  return SESSION_SOURCE.test(`session:${sessionId}`) ? sessionId : undefined;
}

export interface SessionMemorySource {
  sessionFile: string;
  line: number;
  role: "session" | "user";
}

/** Operator-only lookup. Reads session metadata and emits a location, never transcript content. */
export async function locateSessionMemorySource(sessionsRoot: string, source: string): Promise<SessionMemorySource | undefined> {
  const match = SESSION_SOURCE.exec(source);
  if (!match?.[1]) return undefined;
  const [, sessionId, entryId] = match;
  const root = await realpath(sessionsRoot);
  const matches: SessionMemorySource[] = [];
  for (const path of await sessionFiles(root)) {
    const located = await locateInSession(path, root, sessionId, entryId);
    if (located) matches.push(located);
    if (matches.length > 1) throw new Error("More than one stored transcript matches this memory source.");
  }
  return matches[0];
}

async function sessionFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const paths = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl")).map((entry) => join(root, entry.name));
  for (const workspace of entries.filter((entry) => entry.isDirectory() && entry.name !== "artifacts")) {
    const directory = join(root, workspace.name);
    const files = await readdir(directory, { withFileTypes: true });
    for (const file of files) {
      if (file.isFile() && file.name.endsWith(".jsonl")) paths.push(join(directory, file.name));
    }
  }
  return paths;
}

async function locateInSession(path: string, root: string, sessionId: string, entryId?: string): Promise<SessionMemorySource | undefined> {
  const sessionFile = await resolveSessionFile(path, { root });
  const file = await open(sessionFile, readOnlyOpenFlags("no-follow"));
  const stream = file.createReadStream({ highWaterMark: 4_096 });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  let readError: Error | undefined;
  stream.on("error", (error) => { readError = error; lines.close(); });
  let line = 0;
  try {
    for await (const text of lines) {
      line++;
      const record = parseLine(text);
      if (line === 1) {
        if (record?.["type"] !== "session" || record["id"] !== sessionId) return undefined;
        if (entryId === undefined) return { sessionFile, line, role: "session" };
      } else if (record?.["type"] === "message" && record["id"] === entryId) {
        const message = record["message"];
        if (isRecord(message) && message["role"] === "user" && message["psporeUserSource"] === true) {
          return { sessionFile, line, role: "user" };
        }
        return undefined;
      }
    }
    if (readError) throw readError;
    return undefined;
  } finally {
    lines.close();
    stream.destroy();
    await file.close();
  }
}

function parseLine(line: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(line.trim());
    return isRecord(value) ? value : undefined;
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
