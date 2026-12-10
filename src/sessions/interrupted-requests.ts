import { randomUUID } from "node:crypto";

import type { InterruptedRequest } from "../domain/runtime.js";
import { filterMemoryText } from "../memory/memory-privacy.js";
import type { SessionWorkingMemory } from "./working-memory.js";

const MAX_RECEIPTS = 16;
const MAX_PREVIEW_BYTES = 512;
const MAX_FILE_BYTES = 24 * 1024;
const writes = new Map<string, Promise<unknown>>();
const SENSITIVE = /\b(?:pass(?:word|phrase|wd)|credentials?|secrets?|tokens?|cookies?|authorization|oauth|bearer|otp|(?:api|private|access|client|ssh)[ _-]?key)\b|密码|口令|令牌|密钥|凭据|验证码|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]|[A-Za-z0-9_+\/=-]{32,}|```/iu;
const RECEIPT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

type Receipt = InterruptedRequest & { anchor: string | null };
export type InterruptedBranch = { anchors: ReadonlySet<string | null>; consumed: ReadonlySet<string> };

export class InterruptedRequests {
  readonly #storage: SessionWorkingMemory;
  readonly #sessionId: string;
  readonly #upstream: string;
  readonly #branch: () => InterruptedBranch;
  readonly #known = new Map<string, Pick<Receipt, "anchor" | "mode" | "receivedAt">>();
  readonly #consumed = new Set<string>();
  #entries: readonly Receipt[] = [];
  #visible: readonly Receipt[] = [];
  #revision: string | null = null;

  private constructor(storage: SessionWorkingMemory, sessionId: string, upstream: string, branch: () => InterruptedBranch) {
    this.#storage = storage;
    this.#sessionId = sessionId;
    this.#upstream = upstream;
    this.#branch = branch;
  }

  static async open(storage: SessionWorkingMemory, sessionId: string, upstream: string, branch: () => InterruptedBranch,
    onError: (error: unknown) => void): Promise<InterruptedRequests> {
    const state = new InterruptedRequests(storage, sessionId, upstream, branch);
    try {
      await state.#refresh(true);
    } catch (error) {
      onError(error);
    }
    return state;
  }

  get count(): number { return this.#visible.length; }
  get mayHaveRecovered(): boolean { return this.#known.size > 0; }

  async recovered(allowPreview: boolean): Promise<InterruptedRequest[]> {
    return this.#serialize(async () => {
      try { await this.#refresh(); }
      catch { return []; }
      return this.#visible.map(({ id, mode, receivedAt, preview, omitted }) =>
        ({ id, mode, receivedAt, ...(omitted ? { omitted } : allowPreview && preview !== undefined
          ? { preview } : { omitted: "restricted" }) }));
    });
  }

  admit(mode: InterruptedRequest["mode"], receivedAt: string, text: string, anchor: string | null): Promise<string> {
    return this.#serialize(async () => {
      await this.#refresh();
      const current = this.#activeEntries();
      if (current.length >= MAX_RECEIPTS) {
        throw new Error(`This session already has ${MAX_RECEIPTS} unconfirmed requests. Wait for processing or dismiss an interrupted request.`);
      }
      const id = randomUUID();
      const safe = boundPreview(text);
      await this.#replace([...current, { id, mode, receivedAt, anchor, ...safe }]);
      return id;
    });
  }

  consume(id: string): void {
    if (this.#entries.some((entry) => entry.id === id)) this.#consumed.add(id);
  }

  withdraw(id: string, recoveredOnly = false): Promise<boolean> {
    return this.#serialize(async () => {
      await this.#refresh();
      if (recoveredOnly && !this.#visible.some((entry) => entry.id === id)) return false;
      const current = this.#activeEntries();
      if (!current.some((entry) => entry.id === id)) return false;
      await this.#replace(current.filter((entry) => entry.id !== id));
      this.#known.delete(id);
      return true;
    });
  }

  #activeEntries(): readonly Receipt[] {
    return this.#entries.filter(({ id }) => !this.#consumed.has(id));
  }

  async #refresh(registerExisting = false): Promise<void> {
    try {
      const file = await this.#storage.readInterruptedRequests();
      this.#entries = file ? decode(file.text, this.#sessionId, this.#upstream) : [];
      this.#revision = file?.revision ?? null;
      if (registerExisting) {
        for (const { id, anchor, mode, receivedAt } of this.#entries) this.#known.set(id, { anchor, mode, receivedAt });
      }
      this.#refreshVisible();
    } catch (error) {
      this.#entries = [];
      this.#visible = [];
      throw error;
    }
  }

  #refreshVisible(): void {
    if (this.#entries.length === 0) {
      this.#visible = [];
      return;
    }
    const { anchors, consumed } = this.#branch();
    for (const id of consumed) {
      if (this.#entries.some((entry) => entry.id === id)) {
        this.#consumed.add(id);
        this.#known.delete(id);
      }
    }
    this.#visible = this.#entries.filter(({ id, mode, anchor, receivedAt }) => {
      const accepted = this.#known.get(id);
      return accepted?.mode === mode && accepted.anchor === anchor && accepted.receivedAt === receivedAt
        && anchors.has(anchor) && !this.#consumed.has(id);
    });
  }

  async #replace(entries: readonly Receipt[]): Promise<void> {
    const body = JSON.stringify({ version: 1, sessionId: this.#sessionId, upstream: this.#upstream, entries }) + "\n";
    if (Buffer.byteLength(body) > MAX_FILE_BYTES) throw new Error("Interrupted requests exceed the session storage limit");
    await this.#storage.writeInterruptedRequests(body, this.#revision);
    this.#entries = entries;
    for (const id of this.#consumed) {
      if (!entries.some((entry) => entry.id === id)) this.#consumed.delete(id);
    }
    this.#refreshVisible();
  }

  #serialize<T>(operation: () => Promise<T>): Promise<T> {
    const path = this.#storage.directory;
    const task = (writes.get(path) ?? Promise.resolve()).then(operation);
    const settled = task.catch(() => undefined);
    writes.set(path, settled);
    void settled.then(() => { if (writes.get(path) === settled) writes.delete(path); });
    return task;
  }
}

function boundPreview(text: string): Pick<InterruptedRequest, "preview" | "omitted"> {
  if (Buffer.byteLength(text) > MAX_PREVIEW_BYTES) return { omitted: "too-long" };
  if (SENSITIVE.test(text) || filterMemoryText(text) !== text) return { omitted: "sensitive" };
  return { preview: text };
}

function decode(raw: string, sessionId: string, upstream: string): Receipt[] {
  if (Buffer.byteLength(raw) > MAX_FILE_BYTES) throw corrupted();
  const file: unknown = JSON.parse(raw);
  if (!isRecord(file) || file["version"] !== 1 || file["sessionId"] !== sessionId || file["upstream"] !== upstream
    || !Array.isArray(file["entries"]) || file["entries"].length > MAX_RECEIPTS) throw corrupted();
  const seen = new Set();
  return file["entries"].map((entry: unknown): Receipt => {
    if (!isRecord(entry)) throw corrupted();
    const { id, mode, receivedAt, preview, omitted, anchor } = entry;
    if (typeof id !== "string" || !RECEIPT_ID.test(id) || seen.has(id)
      || (mode !== "prompt" && mode !== "steering" && mode !== "followUp")
      || typeof receivedAt !== "string" || receivedAt.length > 32 || !Number.isFinite(Date.parse(receivedAt))
      || (anchor !== null && (typeof anchor !== "string" || !/^[a-z0-9]{1,64}$/i.test(anchor)))) throw corrupted();
    seen.add(id);
    if (preview === undefined && (omitted === "sensitive" || omitted === "too-long")) return { id, mode, receivedAt, anchor, omitted };
    if (omitted === undefined && typeof preview === "string" && boundPreview(preview).preview !== undefined) {
      return { id, mode, receivedAt, anchor, preview };
    }
    throw corrupted();
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function corrupted(): Error {
  return new Error("Invalid interrupted requests file");
}
