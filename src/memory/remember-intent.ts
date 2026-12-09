export const MEMORY_REMEMBER_TOOL_NAME = "memory_remember";
export const REMEMBER_FACT_MAX_LENGTH = 2_000;
export const REMEMBER_BOUNDARY_MIN_LENGTH = 8;
export const REMEMBER_BOUNDARY_MAX_LENGTH = 160;
export const REMEMBER_INPUT_ERROR = "Invalid memory_remember parameters. Supply only one field, sessionFact or crossSessionFact, with a concise fact.";

export interface UserFactBoundaries {
  start: string;
  end: string;
}

type RememberIntent = { target: "session"; fact: string }
  | { target: "global"; fact: string | UserFactBoundaries };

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
  if (typeof fact === "string" && fact.trim() && fact.length <= REMEMBER_FACT_MAX_LENGTH) {
    return name === "sessionFact" ? { target: "session", fact } : { target: "global", fact };
  }
  if (name === "crossSessionFact" && typeof fact === "object" && fact !== null && !Array.isArray(fact)) {
    const { start, end } = fact as Partial<UserFactBoundaries>;
    if (Object.keys(fact).length === 2 && validBoundary(start) && validBoundary(end)) {
      return { target: "global", fact: { start, end } };
    }
  }
  return undefined;
}

function validBoundary(value: unknown): value is string {
  return typeof value === "string" && value === value.trim()
    && value.length >= REMEMBER_BOUNDARY_MIN_LENGTH && value.length <= REMEMBER_BOUNDARY_MAX_LENGTH
    && (value.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 4;
}
