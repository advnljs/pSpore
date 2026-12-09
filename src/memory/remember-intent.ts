export const MEMORY_REMEMBER_TOOL_NAME = "memory_remember";
export const REMEMBER_FACT_MAX_LENGTH = 2_000;
export const REMEMBER_INPUT_ERROR = "Invalid memory_remember parameters. Supply only one field, sessionFact or crossSessionFact, with a concise fact.";

type RememberIntent = { target: "session" | "global"; fact: string };

/** Select the destination identically for raw, prepared, and recorded calls. */
export function rememberIntent(input: unknown): RememberIntent | undefined {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return undefined;
  const fields = Object.entries(input);
  if (fields.some(([name]) => name !== "fact" && name !== "sessionFact" && name !== "crossSessionFact")) return undefined;
  if (fields.length > 1 && fields.some(([name]) => name === "fact")) return undefined;
  // Some providers fill an unused optional field with null.
  const active = fields.filter(([, value]) => value !== null && value !== undefined);
  const selected = active[0];
  if (active.length !== 1 || !selected) return undefined;
  const [name, fact] = selected;
  if (typeof fact !== "string" || !fact.trim() || fact.length > REMEMBER_FACT_MAX_LENGTH) return undefined;
  return { target: name === "sessionFact" ? "session" : "global", fact };
}
