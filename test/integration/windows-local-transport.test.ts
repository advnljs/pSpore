import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  connectWindowsLocalTransport,
  listenWindowsLocalTransport,
} from "../../src/platform/windows-local-transport.js";
import { prepareWindowsPrivateHome } from "../../src/platform/windows-private-storage.js";
import { listenLocalTransport } from "../../src/platform/local-transport.js";
import { ProtocolClient } from "../../src/protocol/client.js";
import { atomicWriteJson } from "../../src/storage/atomic.js";

const windows = process.platform === "win32";

test("loopback TLS authenticates both parties and removes its discovery file on stop", { timeout: 20_000 }, async () => {
  const home = await transportDirectory("pspore-transport-");
  const discovery = join(home, "daemon.transport.json");
  let accepted = 0;
  const close = await listenWindowsLocalTransport(discovery, (socket) => {
    accepted += 1;
    socket.on("data", (data: Buffer) => socket.write(data));
  });
  try {
    const { port } = JSON.parse(await readFile(discovery, "utf8")) as { port: number };
    const incorrect = join(home, "wrong.transport.json");
    await atomicWriteJson(incorrect, { version: 1, port, key: randomBytes(32).toString("base64") });
    const impostor = await connectWindowsLocalTransport(incorrect);
    await assert.rejects(once(impostor, "secureConnect"));
    assert.equal(accepted, 0);

    const client = await connectWindowsLocalTransport(discovery);
    await once(client, "secureConnect");
    const received = once(client, "data");
    client.write("test frame\n");
    const [data] = await received;
    assert.equal(String(data), "test frame\n");
    assert.equal(accepted, 1);

    const plain = createConnection({ host: "127.0.0.1", port });
    await once(plain, "connect");
    const plainClose = once(plain, "close");
    client.destroy();
    await close();
    await plainClose;
    await assert.rejects(readFile(discovery), { code: "ENOENT" });
  } finally {
    await close().catch(() => undefined);
    await rm(home, { recursive: true, force: true });
  }
});

test("the protocol connection timeout covers a peer that never answers hello", { timeout: 20_000 }, async () => {
  const home = await transportDirectory("pspore-proto-timeout-");
  const socketPath = join(home, windows ? "daemon.transport.json" : "daemon.sock");
  const server = createServer();
  const sockets = new Set<Socket>();
  const onConnection = (socket: Socket) => {
    sockets.add(socket);
    socket.resume();
  };
  const close = windows ? await listenWindowsLocalTransport(socketPath, onConnection) : async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  if (!windows) {
    server.on("connection", onConnection);
    server.listen(socketPath);
    await once(server, "listening");
  }
  const client = new ProtocolClient({ socketPath, clientId: "test-timeout", connectTimeoutMs: windows ? 3_000 : 100 });
  try {
    await assert.rejects(client.connect(), { code: "ETIMEDOUT", message: "Protocol connection timed out" });
    assert.equal(sockets.size, 1);
  } finally {
    await client.close();
    for (const socket of sockets) socket.destroy();
    await close();
    await rm(home, { recursive: true, force: true });
  }
});

async function transportDirectory(prefix: string): Promise<string> {
  if (!windows) return mkdtemp(join(tmpdir(), prefix));
  const directory = join(homedir(), `${prefix}${randomUUID()}`);
  await prepareWindowsPrivateHome(directory);
  return directory;
}

test("a peer closing before hello is a recoverable connection reset", async (t) => {
  const home = await transportDirectory("pspore-early-close-");
  const socketPath = join(home, windows ? "daemon.transport.json" : "daemon.sock");
  t.after(() => rm(home, { recursive: true, force: true }));
  const stop = await listenLocalTransport(socketPath, (socket) => {
    socket.once("data", () => socket.end());
  });
  const client = new ProtocolClient({ socketPath, clientId: "early-close" });
  try {
    await assert.rejects(client.connect(), { code: "ECONNRESET" });
  } finally {
    await client.close();
    await stop();
  }
});
