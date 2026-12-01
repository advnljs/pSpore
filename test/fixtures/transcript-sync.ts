import assert from "node:assert/strict";
import { open, type FileHandle } from "node:fs/promises";
import type { TestContext } from "node:test";

export function syncGate(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

export async function interceptTranscriptSync(t: TestContext, path: string | undefined, beforeSync: () => void | Promise<void>): Promise<void> {
  assert.ok(path);
  const transcript = await open(path, "r");
  const { dev, ino } = await transcript.stat({ bigint: true });
  const prototype = Object.getPrototypeOf(transcript) as Pick<FileHandle, "sync">;
  await transcript.close();
  const sync = prototype.sync;
  t.mock.method(prototype, "sync", async function (this: FileHandle): Promise<void> {
    const current = await this.stat({ bigint: true });
    if (current.dev === dev && current.ino === ino) await beforeSync();
    await sync.call(this);
  });
}
