import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmod, lstat, unlink } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";

import type { KernelState, PublicKernelEvent } from "../kernel/state.js";
import { listenWindowsLocalTransport } from "../platform/windows-local-transport.js";
import { CommandError } from "../protocol/errors.js";
import { boundPublishedValue, measurePublishedValue } from "../protocol/limits.js";
import {
  DEFAULT_MAX_SERVER_MESSAGE_BYTES,
  encodeServerFrame,
  SERVER_FRAME_CHUNKS_CAPABILITY,
} from "../protocol/server-frame-codec.js";
import {
  decodeClientFrame,
  DEFAULT_MAX_FRAME_BYTES,
  encodeFrame,
  PROTOCOL_VERSION,
  ProtocolError,
  toEventEnvelope,
  type ClientHelloFrame,
  type CommandEnvelope,
  type EventEnvelope,
  type ResponseEnvelope,
  type ServerHelloFrame,
} from "../protocol/schema.js";

export interface LocalGatewayOptions {
  socketPath: string;
  instanceId: string;
  snapshot: () => KernelState;
  handleCommand: (command: CommandEnvelope) => Promise<unknown>;
  streamId?: string;
  replayCapacity?: number;
  commandCacheCapacity?: number;
  maxFrameBytes?: number;
  /** Ceiling for a single connection's undecoded *incoming* buffer. */
  maxPendingBytes?: number;
  /** Ceiling for a single connection's queued *outgoing* bytes. */
  maxOutgoingBytes?: number;
  maxServerMessageBytes?: number;
  /** Ceiling for the retained replay window, measured in payload characters. */
  maxReplayBytes?: number;
  idFactory?: () => string;
  /** Reports a dropped connection or an undeliverable frame to the daemon log. */
  onWarning?: (message: string) => void;
}

/**
 * Long agent runs push far more through a connection than an idle session does,
 * and a client that is busy rendering can legitimately fall a few megabytes
 * behind. Dropping it at that point is what surfaced as "lost connection" in
 * the middle of a task, so the ceiling is generous enough that only a client
 * which has genuinely stopped reading reaches it.
 */
const DEFAULT_MAX_OUTGOING_BYTES = 64 * 1_048_576;

/**
 * Durable events carry session snapshots, so a replay window counted only in
 * events retains one transcript copy per entry — hundreds of megabytes over a
 * long run. A reconnecting client whose cursor falls outside the window simply
 * takes the authoritative snapshot from the handshake instead, so trading
 * replay depth for bounded memory costs nothing but a little extra traffic.
 */
const DEFAULT_MAX_REPLAY_BYTES = 16 * 1_048_576;

/**
 * Frames on one connection are otherwise handled strictly in order. A manual
 * compaction waits on the model for as long as the summary takes, so in order
 * it would hold back everything the same client sends after it — including the
 * Stop meant to end it. Session-level ordering is still enforced by the
 * application, which serializes commands per session.
 */
const DETACHED_COMMANDS: ReadonlySet<string> = new Set(["session.compact"]);

interface ConnectionState {
  socket: Socket;
  authenticated: boolean;
  clientId: string | undefined;
  pending: Buffer;
  /** Offset into `pending` already scanned for a frame delimiter. */
  scanned: number;
  processing: Promise<void>;
  supportsServerFrameChunks: boolean;
  failed: boolean;
  /**
   * Transient events this connection did not receive because its socket was
   * still draining. The count rides along on the next event so the client can
   * advance its cursor instead of reading the jump as a lost-event gap and
   * tearing the connection down mid-task.
   */
  skippedEvents: number;
}

export class LocalGateway {
  readonly #socketPath: string;
  readonly #instanceId: string;
  readonly #snapshot: () => KernelState;
  readonly #handleCommand: (command: CommandEnvelope) => Promise<unknown>;
  readonly #streamId: string;
  readonly #replayCapacity: number;
  readonly #commandCacheCapacity: number;
  readonly #maxFrameBytes: number;
  readonly #maxPendingBytes: number;
  readonly #maxOutgoingBytes: number;
  readonly #maxServerMessageBytes: number;
  readonly #maxReplayBytes: number;
  readonly #idFactory: () => string;
  readonly #onWarning: (message: string) => void;
  readonly #connections = new Set<ConnectionState>();
  readonly #replay: Array<{ envelope: EventEnvelope; cost: number }> = [];
  #replayBytes = 0;
  readonly #commandCache = new Map<string, ResponseEnvelope>();
  /** A retry can arrive while a detached command is still running. */
  readonly #inflight = new Map<string, Promise<ResponseEnvelope>>();
  #closeServer: (() => Promise<void>) | undefined;
  #starting = false;
  #seq = 0;

  constructor(options: LocalGatewayOptions) {
    this.#socketPath = options.socketPath;
    this.#instanceId = options.instanceId;
    this.#snapshot = options.snapshot;
    this.#handleCommand = options.handleCommand;
    this.#streamId = options.streamId ?? "kernel";
    this.#replayCapacity = options.replayCapacity ?? 1_024;
    this.#commandCacheCapacity = options.commandCacheCapacity ?? 2_048;
    this.#maxFrameBytes = options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES;
    this.#maxPendingBytes = options.maxPendingBytes ?? this.#maxFrameBytes * 2;
    this.#maxOutgoingBytes = options.maxOutgoingBytes ?? DEFAULT_MAX_OUTGOING_BYTES;
    this.#maxServerMessageBytes = options.maxServerMessageBytes ?? DEFAULT_MAX_SERVER_MESSAGE_BYTES;
    this.#maxReplayBytes = options.maxReplayBytes ?? DEFAULT_MAX_REPLAY_BYTES;
    this.#idFactory = options.idFactory ?? randomUUID;
    this.#onWarning = options.onWarning ?? (() => undefined);
  }

  get latestSeq(): number {
    return this.#seq;
  }

  async start(): Promise<void> {
    if (this.#starting || this.#closeServer) throw new Error("Local gateway is already started");
    this.#starting = true;
    try {
      const listen = process.platform === "win32" ? listenWindowsLocalTransport : listenUnixSocket;
      this.#closeServer = await listen(this.#socketPath, (socket) => this.#accept(socket));
    } finally {
      this.#starting = false;
    }
  }

  publish(event: PublicKernelEvent): EventEnvelope {
    const bounded = measurePublishedValue(event.payload);
    const envelope = toEventEnvelope({ ...event, payload: bounded.value }, this.#streamId, ++this.#seq);
    if (event.durable) {
      this.#replay.push({ envelope, cost: bounded.cost });
      this.#replayBytes += bounded.cost;
      while (
        this.#replay.length > this.#replayCapacity
        || (this.#replayBytes > this.#maxReplayBytes && this.#replay.length > 1)
      ) {
        this.#replayBytes -= this.#replay.shift()?.cost ?? 0;
      }
    }
    for (const connection of this.#connections) {
      if (!connection.authenticated) continue;
      this.#write(connection, envelope);
    }
    return envelope;
  }

  async stop(): Promise<void> {
    const closeServer = this.#closeServer;
    if (!closeServer) return;
    this.#closeServer = undefined;
    for (const connection of this.#connections) connection.socket.destroy();
    await closeServer();
  }

  #accept(socket: Socket): void {
    socket.setNoDelay(true);
    const connection: ConnectionState = {
      socket,
      authenticated: false,
      clientId: undefined,
      pending: Buffer.alloc(0),
      scanned: 0,
      processing: Promise.resolve(),
      supportsServerFrameChunks: false,
      failed: false,
      skippedEvents: 0,
    };
    this.#connections.add(connection);
    socket.on("data", (chunk: Buffer) => this.#receive(connection, chunk));
    socket.on("error", () => undefined);
    socket.on("close", () => this.#connections.delete(connection));
  }

  #receive(connection: ConnectionState, chunk: Buffer): void {
    if (connection.failed) return;
    connection.pending = Buffer.concat([connection.pending, chunk]);
    for (;;) {
      // Rescanning from byte zero on every read makes a large frame that
      // arrives in many small reads quadratic, which is exactly the shape of a
      // long run's traffic. Only the bytes that just arrived need scanning.
      const delimiter = connection.pending.indexOf(0x0a, connection.scanned);
      if (delimiter < 0) {
        connection.scanned = connection.pending.byteLength;
        break;
      }
      const line = connection.pending.subarray(0, delimiter);
      connection.pending = connection.pending.subarray(delimiter + 1);
      connection.scanned = 0;
      connection.processing = connection.processing
        .then(async () => this.#handleFrame(connection, line))
        .catch((error: unknown) => this.#protocolFailure(connection, normalizeProtocolError(error)));
    }
    if (connection.pending.byteLength > this.#maxPendingBytes) {
      this.#protocolFailure(connection, new ProtocolError("pending_bytes_exceeded", "Connection input buffer exceeded"));
      return;
    }
    if (connection.pending.byteLength > this.#maxFrameBytes) {
      this.#protocolFailure(connection, new ProtocolError("frame_too_large", "Protocol frame exceeded limit"));
    }
  }

  async #handleFrame(connection: ConnectionState, line: Uint8Array): Promise<void> {
    if (connection.failed) return;
    const frame = decodeClientFrame(line, this.#maxFrameBytes);
    if (!connection.authenticated) {
      if (frame.kind !== "hello") throw new ProtocolError("hello_required", "First frame must be hello");
      this.#hello(connection, frame);
      return;
    }
    if (frame.kind === "hello") throw new ProtocolError("duplicate_hello", "Connection is already authenticated");
    if (frame.clientId !== connection.clientId) {
      throw new ProtocolError("client_mismatch", "Command clientId does not match hello clientId");
    }
    if (DETACHED_COMMANDS.has(frame.type)) {
      void this.#command(connection, frame)
        .catch((error: unknown) => this.#protocolFailure(connection, normalizeProtocolError(error)));
      return;
    }
    await this.#command(connection, frame);
  }

  #hello(connection: ConnectionState, hello: ClientHelloFrame): void {
    connection.authenticated = true;
    connection.clientId = hello.clientId;
    connection.supportsServerFrameChunks = hello.capabilities.includes(SERVER_FRAME_CHUNKS_CAPABILITY);
    const cursor = hello.cursors[this.#streamId] ?? 0;
    const oldest = this.#replay[0]?.envelope.seq ?? this.#seq + 1;
    const acknowledgement: ServerHelloFrame = {
      v: PROTOCOL_VERSION,
      kind: "hello_ack",
      id: this.#idFactory(),
      protocolVersion: PROTOCOL_VERSION,
      instanceId: this.#instanceId,
      streamId: this.#streamId,
      latestSeq: this.#seq,
      replayFromSeq: oldest,
      // An unbounded snapshot is the one frame a client can never skip: it
      // rides on every reconnect, so a client that rejects it once rejects it
      // forever. Bounding it here keeps a huge session recoverable.
      snapshot: boundPublishedValue(this.#snapshot()),
    };
    this.#write(connection, acknowledgement);
    if (cursor >= oldest - 1) {
      for (const entry of this.#replay) {
        if (entry.envelope.seq > cursor) this.#write(connection, entry.envelope);
      }
    }
  }

  async #command(connection: ConnectionState, command: CommandEnvelope): Promise<void> {
    const cacheKey = `${command.clientId}\0${command.id}`;
    const cached = this.#commandCache.get(cacheKey);
    if (cached) {
      this.#write(connection, cached);
      return;
    }
    let pending = this.#inflight.get(cacheKey);
    if (!pending) {
      pending = this.#respond(command).then((response) => {
        this.#remember(cacheKey, response);
        return response;
      }).finally(() => this.#inflight.delete(cacheKey));
      this.#inflight.set(cacheKey, pending);
    }
    this.#write(connection, await pending);
  }

  async #respond(command: CommandEnvelope): Promise<ResponseEnvelope> {
    let response: ResponseEnvelope;
    const currentRevision = this.#snapshot().revision;
    if (command.expectedRevision !== undefined && command.expectedRevision !== currentRevision) {
      response = this.#errorResponse(
        command.id,
        "revision_conflict",
        `Expected revision ${command.expectedRevision}, current revision is ${currentRevision}`,
        currentRevision,
      );
    } else {
      try {
        const payload = await this.#handleCommand(command);
        response = {
          v: PROTOCOL_VERSION,
          kind: "response",
          id: this.#idFactory(),
          commandId: command.id,
          ok: true,
          payload: boundPublishedValue(payload),
        };
      } catch (error) {
        const normalized = error instanceof CommandError ? error : new CommandError("command_failed", toError(error).message);
        response = this.#errorResponse(command.id, normalized.code, normalized.message);
      }
    }
    return response;
  }

  #errorResponse(commandId: string, code: string, message: string, currentRevision?: number): ResponseEnvelope {
    return {
      v: PROTOCOL_VERSION,
      kind: "response",
      id: this.#idFactory(),
      commandId,
      ok: false,
      error: { code, message, ...(currentRevision === undefined ? {} : { currentRevision }) },
    };
  }

  #remember(key: string, response: ResponseEnvelope): void {
    this.#commandCache.set(key, response);
    if (this.#commandCache.size > this.#commandCacheCapacity) {
      const oldest = this.#commandCache.keys().next().value as string | undefined;
      if (oldest !== undefined) this.#commandCache.delete(oldest);
    }
  }

  #write(connection: ConnectionState, frame: ServerHelloFrame | ResponseEnvelope | EventEnvelope): void {
    if (connection.socket.destroyed) return;
    const transient = frame.kind === "event" && !frame.durable;
    // Transient frames are droppable by design; a client that cannot keep up sheds
    // them rather than being torn down, which is what used to make long runs
    // flap between connected and reconnecting.
    if (transient && connection.socket.writableNeedDrain) {
      connection.skippedEvents += 1;
      return;
    }
    if (connection.socket.writableLength > this.#maxOutgoingBytes) {
      if (transient) {
        connection.skippedEvents += 1;
        return;
      }
      this.#drop(connection, `client ${connection.clientId ?? "unknown"} stopped reading with `
        + `${connection.socket.writableLength} bytes queued`);
      return;
    }
    // Only an event can carry the pending skip count forward, so hello and
    // response frames must leave it untouched: clearing it there would strand
    // the client behind the sequence with nothing to explain the jump.
    const carriesSkip = frame.kind === "event" && connection.skippedEvents > 0;
    const outgoing = carriesSkip ? { ...frame, skipped: connection.skippedEvents } : frame;
    let encoded: readonly string[];
    try {
      encoded = connection.supportsServerFrameChunks
        ? encodeServerFrame(outgoing, {
          maxFrameBytes: this.#maxFrameBytes,
          maxMessageBytes: this.#maxServerMessageBytes,
          idFactory: this.#idFactory,
        })
        : [encodeFrame(outgoing)];
    } catch (error) {
      // Encoding is per connection, but a failure here means this frame can
      // never reach this client. Dropping only the connection keeps the rest of
      // the broadcast — and the daemon — intact.
      this.#drop(connection, `frame ${frame.kind} could not be encoded: ${toError(error).message}`);
      return;
    }
    for (const chunk of encoded) connection.socket.write(chunk);
    if (frame.kind === "event") connection.skippedEvents = 0;
  }

  #drop(connection: ConnectionState, reason: string): void {
    this.#onWarning(`Dropped protocol connection: ${reason}`);
    connection.socket.destroy(new Error(reason));
  }

  #protocolFailure(connection: ConnectionState, error: ProtocolError): void {
    if (connection.failed || connection.socket.destroyed) return;
    connection.failed = true;
    const response = this.#errorResponse("protocol", error.code, error.message);
    connection.socket.end(encodeFrame(response));
  }
}

async function listenUnixSocket(path: string, onConnection: (socket: Socket) => void): Promise<() => Promise<void>> {
  await removeOwnedSocket(path);
  const server = createServer(onConnection);
  try {
    server.listen(path);
    await once(server, "listening");
    await chmod(path, 0o600);
  } catch (error) {
    server.close();
    throw error;
  }
  return async () => {
    await closeUnixSocket(server);
    await unlink(path).catch((error: unknown) => {
      if (!isNodeError(error) || error.code !== "ENOENT") throw error;
    });
  };
}

async function closeUnixSocket(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

async function removeOwnedSocket(path: string): Promise<void> {
  try {
    const metadata = await lstat(path);
    if (!metadata.isSocket()) throw new Error(`Refusing to replace non-socket runtime path: ${path}`);
    await unlink(path);
  } catch (error) {
    if (!isNodeError(error) || error.code !== "ENOENT") throw error;
  }
}

function normalizeProtocolError(error: unknown): ProtocolError {
  return error instanceof ProtocolError ? error : new ProtocolError("protocol_error", toError(error).message);
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
