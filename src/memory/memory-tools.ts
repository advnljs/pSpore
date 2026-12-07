import { Type, type Static } from "typebox";
import { Value } from "typebox/value";

import { defineTool, type ToolDefinition } from "../pi/define-tool.js";
import { type CuratedEntry, ENTRY_ID_PATTERN, type MemoryService, SOURCE_REFERENCE_PATTERN } from "./memory-service.js";

const appendParameters = Type.Object(
  {
    fact: Type.String({ minLength: 1, maxLength: 2_000 }),
    runId: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
  },
  { additionalProperties: false },
);

const curateParameters = Type.Object(
  {
    expectedSha256: Type.String({ pattern: ENTRY_ID_PATTERN }),
    entries: Type.Array(
      Type.Object({
        operation: Type.Optional(Type.Enum(["add", "replace", "remove"], { type: "string" })),
        entryId: Type.Optional(Type.String({ pattern: ENTRY_ID_PATTERN })),
        fact: Type.Optional(Type.String({ minLength: 1, maxLength: 2_000 })),
        sources: Type.Optional(Type.Array(
          Type.String({ pattern: SOURCE_REFERENCE_PATTERN }),
          { minItems: 1, maxItems: 20 },
        )),
        replaceSources: Type.Optional(Type.Boolean()),
      }, { additionalProperties: false }),
      { minItems: 1, maxItems: 50 },
    ),
  },
  { additionalProperties: false },
);

export function createMemoryTools(sessionId: string, memory: MemoryService): readonly ToolDefinition[] {
  const append = defineTool({
    name: "memory_append",
    label: "Append Memory",
    description: "Log a concise sourced observation as history. Supply runId only for a current run. Omit credentials and raw output.",
    parameters: appendParameters,
    executionMode: "sequential",
    execute: async (_toolCallId, params, signal) => {
      throwIfAborted(signal);
      if (!Value.Check(appendParameters, params)) {
        throw new Error("Invalid memory_append parameters. Supply fact text and an optional runId.");
      }
      const result = await memory.append(params.fact, {
        sessionId,
        ...(params.runId === undefined ? {} : { runId: params.runId }),
      });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], details: result };
    },
  });
  const curate = defineTool({
    name: "memory_curate",
    label: "Curate Memory",
    description: [
      "Curate durable cross-session facts and preferences in MEMORY.md on the turn the user asks to remember them. Keep one-off details in the session. Read MEMORY.md for the exact current SHA-256. Use replace for corrections to an existing entry. entryId is the pSpore-memory-entry hash.",
      "Default add takes fact and sources. Replace also needs entryId. Remove takes entryId only.",
      "Sources are session:ID, run:ID or file:workspace/path.md. On replace, merge sources by default or set replaceSources.",
    ].join(" "),
    parameters: curateParameters,
    prepareArguments: prepareCurateParameters,
    executionMode: "sequential",
    execute: async (_toolCallId, params, signal) => {
      throwIfAborted(signal);
      const { expectedSha256, entries } = parseCurateParameters(params);
      const result = await memory.curate(expectedSha256, entries);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], details: result };
    },
  });
  return [append, curate];
}

function parseCurateParameters(input: unknown): { expectedSha256: string; entries: CuratedEntry[] } {
  const prepared = prepareCurateParameters(input);
  const entries = prepared.entries.map((entry, index): CuratedEntry => {
    const { operation = "add", entryId, fact, sources, replaceSources } = entry;
    const invalid = (message: string) => new Error(`memory_curate entries[${index}]: ${message}`);
    if (operation === "remove") {
      if (entryId === undefined) throw invalid("remove requires entryId");
      return { operation, entryId };
    }
    if (fact === undefined || sources === undefined) throw invalid(`${operation} requires fact and sources`);
    if (operation === "add") return { operation, fact, sources };
    if (entryId === undefined) throw invalid("replace requires entryId");
    return { operation, entryId, fact, sources, ...(replaceSources === undefined ? {} : { replaceSources }) };
  });
  return { expectedSha256: prepared.expectedSha256, entries };
}

function prepareCurateParameters(input: unknown): Static<typeof curateParameters> {
  // The published schema lets providers see every operation's fields. Only the
  // selected operation decides which of those fields are meaningful.
  const prepared = isRecord(input) && Array.isArray(input["entries"]) && input["entries"].length <= 50
    ? { ...input, entries: input["entries"].map(projectCurateEntry) } : input;
  if (!Value.Check(curateParameters, prepared)) {
    throw new Error("Invalid memory_curate parameters. Use the exact expectedSha256 from reading MEMORY.md and 1 to 50 entry objects with the documented fields and types.");
  }
  return prepared;
}

function projectCurateEntry(entry: unknown): unknown {
  if (!isRecord(entry)) return entry;
  const projected = { ...entry };
  const operation = projected["operation"];
  if (operation === undefined || operation === "add") {
    delete projected["entryId"];
    delete projected["replaceSources"];
  } else if (operation === "remove") {
    delete projected["fact"];
    delete projected["sources"];
    delete projected["replaceSources"];
  }
  return projected;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("Operation aborted");
}
