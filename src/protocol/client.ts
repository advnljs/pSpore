import { randomUUID } from "node:crypto";
import type { Socket } from "node:net";

import { platformAgentToolCapabilities, requiresAgentToolUpgrade } from "../platform/agent-tool-contract.js";
import { connectLocalTransport, localConnectTimeoutMs } from "../platform/local-transport.js";
import { ACTIVE_TRANSCRIPTS_CAPABILITY } from "./active-transcripts.js";
import { CommandError } from "./errors.js";
import {
  DEFAULT_MAX_FRAME_BYTES,
  encodeFrame,
  PROTOCOL_VERSION,
  type ClientHelloFrame,
  type CommandEnvelope,
  type EventEnvelope,
  type ResponseEnvelope,
  type ServerFrame,
  type ServerHelloFrame,
} from "./schema.js";
import {
  DEFAULT_MAX_SERVER_MESSAGE_BYTES,
  ServerFrameDecoder,
  SERVER_FRAME_CHUNKS_CAPABILITY,
} from "./server-frame-codec.js";

export interface ProtocolClientOptions {
  socketPath: string;
  clientId: string;
  capabilities?: string[];
  cursors?: Record<string, number>;
  maxFrameBytes?: number;
  maxServerMessageBytes?: number;
  connectTimeoutMs?: number;
  idFactory?: () => string;
}

interface PendingCommand {
  resolve: (response: ResponseEnvelope) => void;
  reject: (error: Error) => void;
}

// Previously accepted work can still finish, including its queued messages,
// approvals and cancellations. Only a new invocation needs the tool contract.
const STARTS_AGENT_WORK = new Set(["session.prompt", "agent.spawn", "agent.send", "job.run"]);

export class ProtocolClient {
  readonly #options: ProtocolClientOptions;
  readonly #idFactory: () => string;
  readonly #decoder: ServerFrameDecoder;
  readonly #listeners = new Set<(event: EventEnvelope) => void>();
  readonly #connectionListeners = new Set<(connected: boolean, error?: Error) => void>();
  readonly #pendingCommands = new Map<string, PendingCommand>();
  #opening: AbortController | undefined;
  #socket: Socket | undefined;
  #pending = Buffer.alloc(0);
  /** Offset into `#pending` already scanned for a frame delimiter. */
  #scanned = 0;
  #helloWaiter: PendingCommand | undefined;
  #hello: ServerHelloFrame | undefined;
  #lastSeq: Record<string, number>;

  constructor(options: ProtocolClientOptions) {
    this.#options = options;
    this.#idFactory = options.idFactory ?? randomUUID;
    this.#decoder = new ServerFrameDecoder({
      maxFrameBytes: options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES,
      maxMessageBytes: options.maxServerMessageBytes ?? DEFAULT_MAX_SERVER_MESSAGE_BYTES,
    });
    this.#lastSeq = { ...(options.cursors ?? {}) };
  }

  get hello(): ServerHelloFrame | undefined {
    return this.#hello ? structuredClone(this.#hello) : undefined;
  }

  get cursors(): Record<string, number> {
    return { ...this.#lastSeq };
  }

  async connect(): Promise<ServerHelloFrame> {
    if (this.#opening || this.#socket) throw new Error("Protocol client is already connected");
    const opening = new AbortController();
    this.#opening = opening;
    const timeout = this.#options.connectTimeoutMs ?? localConnectTimeoutMs;
    const timer = timeout === undefined ? undefined : setTimeout(
      () => opening.abort(Object.assign(new Error("Protocol connection timed out"), { code: "ETIMEDOUT" })),
      timeout,
    ).unref();
    try {
      return await this.#connect(opening.signal);
    } finally {
      clearTimeout(timer);
      if (this.#opening === opening) this.#opening = undefined;
    }
  }

  async #connect(signal: AbortSignal): Promise<ServerHelloFrame> {
    const socket = await connectLocalTransport(this.#options.socketPath, signal);
    if (signal.aborted) {
      socket.destroy();
      signal.throwIfAborted();
    }
    this.#socket = socket;
    this.#pending = Buffer.alloc(0);
    this.#scanned = 0;
    this.#decoder.reset();
    socket.setNoDelay(true);
    socket.on("data", (chunk: Buffer) => {
      if (this.#socket === socket) this.#receive(chunk);
    });
    socket.on("error", (error) => this.#disconnect(socket, error));
    socket.on("close", () => {
      const error = new Error("Protocol connection closed");
      this.#disconnect(socket, this.#hello ? error : Object.assign(error, { code: "ECONNRESET" }));
    });
    const abort = () => socket.destroy();
    signal.addEventListener("abort", abort, { once: true });
    try {
      signal.throwIfAborted();
      return await this.#sendHello(socket);
    } catch (error) {
      socket.destroy();
      signal.throwIfAborted();
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }

  #sendHello(socket: Socket): Promise<ServerHelloFrame> {
    const hello = new Promise<ServerHelloFrame>((resolve, reject) => {
      this.#helloWaiter = {
        resolve: (response) => reject(new Error(response.error?.message ?? "Handshake failed")),
        reject,
      };
      this.#resolveHello = resolve;
    });
    const capabilities = new Set(this.#options.capabilities ?? []);
    for (const capability of platformAgentToolCapabilities()) capabilities.add(capability);
    capabilities.add(SERVER_FRAME_CHUNKS_CAPABILITY);
    const frame: ClientHelloFrame = {
      v: PROTOCOL_VERSION,
      kind: "hello",
      id: this.#idFactory(),
      clientId: this.#options.clientId,
      supportedVersions: [PROTOCOL_VERSION],
      capabilities: [...capabilities],
      cursors: this.cursors,
    };
    socket.write(encodeFrame(frame));
    return hello;
  }

  #resolveHello: ((hello: ServerHelloFrame) => void) | undefined;

  subscribe(listener: (event: EventEnvelope) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  subscribeConnection(listener: (connected: boolean, error?: Error) => void): () => void {
    this.#connectionListeners.add(listener);
    return () => this.#connectionListeners.delete(listener);
  }

  async command<T = unknown>(
    type: string,
    payload: unknown,
    options: { id?: string; sessionId?: string; expectedRevision?: number } = {},
  ): Promise<T> {
    const socket = this.#socket;
    if (!socket || socket.destroyed || !this.#hello) throw new Error("Protocol client is not connected");
    if (STARTS_AGENT_WORK.has(type) && requiresAgentToolUpgrade(this.#hello.capabilities)) {
      throw new CommandError("agent_upgrade_required",
        "The running Agent uses an older tool policy. After its current tasks finish, switch to the updated Agent in the desktop app or run pspore service restart from the updated installation.");
    }
    const id = options.id ?? this.#idFactory();
    const frame: CommandEnvelope = {
      v: PROTOCOL_VERSION,
      kind: "command",
      id,
      clientId: this.#options.clientId,
      type,
      payload,
      ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
      ...(options.expectedRevision === undefined ? {} : { expectedRevision: options.expectedRevision }),
    };
    const response = new Promise<ResponseEnvelope>((resolve, reject) => {
      this.#pendingCommands.set(id, { resolve, reject });
    });
    socket.write(encodeFrame(frame));
    const result = await response;
    if (!result.ok) {
      const error = new Error(result.error?.message ?? "Protocol command failed");
      Object.assign(error, { code: result.error?.code, currentRevision: result.error?.currentRevision });
      throw error;
    }
    return result.payload as T;
  }

  async close(): Promise<void> {
    this.#opening?.abort(new Error("Protocol connection closed"));
    this.#opening = undefined;
    const socket = this.#socket;
    if (!socket) return;
    if (!socket.destroyed) {
      await new Promise<void>((resolve) => {
        const finished = () => {
          socket.off("close", finished);
          resolve();
        };
        socket.once("close", finished);
        socket.end(finished);
      });
    }
    this.#disconnect(socket, new Error("Protocol connection closed"));
  }

  #receive(chunk: Buffer): void {
    this.#pending = Buffer.concat([this.#pending, chunk]);
    const maxFrameBytes = this.#options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES;
    for (;;) {
      // A megabyte-sized chunk frame arrives as many small reads. Scanning only
      // the newly arrived bytes keeps that linear instead of quadratic, which
      // matters on the streaming traffic of a long run.
      const delimiter = this.#pending.indexOf(0x0a, this.#scanned);
      if (delimiter < 0) {
        this.#scanned = this.#pending.byteLength;
        break;
      }
      const line = this.#pending.subarray(0, delimiter);
      this.#pending = this.#pending.subarray(delimiter + 1);
      this.#scanned = 0;
      if (line.byteLength > maxFrameBytes) {
        this.#socket?.destroy(new Error("Server frame exceeded protocol limit"));
        return;
      }
      try {
        const frame = this.#decoder.decode(line);
        if (frame) this.#handleServerFrame(frame);
      } catch (error) {
        this.#socket?.destroy(toError(error));
        return;
      }
    }
    if (this.#pending.byteLength > maxFrameBytes) {
      this.#socket?.destroy(new Error("Server frame exceeded protocol limit"));
    }
  }

  #handleServerFrame(frame: ServerFrame): void {
    if (frame.kind === "hello_ack") {
      if (this.#hello) {
        this.#socket?.destroy(new Error("Server sent duplicate hello acknowledgement"));
        return;
      }
      // The frame was just decoded from the wire and is referenced nowhere else,
      // so the handshake hands it over as-is. Cloning a whole kernel snapshot
      // twice per connect is pure cost on exactly the path a reconnect retries.
      this.#hello = frame;
      if (Array.isArray(frame.capabilities) && frame.capabilities.includes(ACTIVE_TRANSCRIPTS_CAPABILITY)) {
        this.#lastSeq[frame.streamId] = frame.latestSeq;
      }
      const resolve = this.#resolveHello;
      this.#resolveHello = undefined;
      this.#helloWaiter = undefined;
      resolve?.(frame);
      for (const listener of this.#connectionListeners) listener(true);
      return;
    }
    if (frame.kind === "event") {
      const previous = this.#lastSeq[frame.streamId] ?? 0;
      if (frame.seq > previous) this.#lastSeq[frame.streamId] = frame.seq;
      // A single subscriber cannot observe another's mutations, and the client
      // keeps no reference to the event, so only a shared fan-out needs copies.
      const shared = this.#listeners.size > 1;
      for (const listener of this.#listeners) listener(shared ? structuredClone(frame) : frame);
      return;
    }
    if (frame.kind === "response") {
      if (frame.commandId === "protocol" && this.#helloWaiter) {
        this.#helloWaiter.resolve(frame);
        this.#helloWaiter = undefined;
        return;
      }
      const pending = this.#pendingCommands.get(frame.commandId);
      if (!pending) return;
      this.#pendingCommands.delete(frame.commandId);
      pending.resolve(frame);
    }
  }

  #disconnect(socket: Socket, error: Error): void {
    if (this.#socket !== socket) return;
    this.#socket = undefined;
    this.#hello = undefined;
    this.#pending = Buffer.alloc(0);
    this.#scanned = 0;
    this.#decoder.reset();
    this.#resolveHello = undefined;
    this.#helloWaiter?.reject(error);
    this.#helloWaiter = undefined;
    for (const pending of this.#pendingCommands.values()) pending.reject(error);
    this.#pendingCommands.clear();
    for (const listener of this.#connectionListeners) listener(false, error);
  }
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
