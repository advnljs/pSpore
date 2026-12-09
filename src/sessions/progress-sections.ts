const OPEN_FACTS = "<!-- pSpore-session-facts:begin -->";
const CLOSE_FACTS = "<!-- pSpore-session-facts:end -->";
const LINE_BREAK = /\r\n|[\r\n\u0085\u2028\u2029]/u;
export const PROGRESS_LINE = /[^\r\n\u0085\u2028\u2029]*(?:\r\n|[\r\n\u0085\u2028\u2029])|[^\r\n\u0085\u2028\u2029]+$/gu;

export const PROGRESS_FACTS_HEADING = "## Confirmed session facts";

export interface FactSection {
  markerLines: readonly [number, number];
  start: number;
  end: number;
  factsEnd: number;
  facts: string;
  heading: boolean;
}

function containsFactMarker(text: string): boolean {
  return text.includes(OPEN_FACTS) || text.includes(CLOSE_FACTS);
}

export function inspectProgressSections(text: string): FactSection | "malformed" | undefined {
  if (!containsFactMarker(text)) return undefined;
  const lines = [...text.matchAll(PROGRESS_LINE)];
  const markers = lines.flatMap(([line], index) => {
    const marker = line.trim();
    return marker === OPEN_FACTS || marker === CLOSE_FACTS ? [{ index, marker }] : [];
  });
  if (markers.length === 0) return undefined;
  const [opening, closing] = markers;
  if (markers.length !== 2 || opening?.marker !== OPEN_FACTS || closing?.marker !== CLOSE_FACTS) return "malformed";
  const first = lines[opening.index]!;
  const last = lines[closing.index]!;
  const heading = opening.index + 1 < closing.index && lines[opening.index + 1]?.[0].trim() === PROGRESS_FACTS_HEADING;
  const contentStart = lines[opening.index + (heading ? 2 : 1)]!.index;
  return {
    markerLines: [opening.index, closing.index],
    start: first.index,
    end: last.index + last[0].length,
    factsEnd: last.index,
    facts: text.slice(contentStart, last.index),
    heading,
  };
}

export function writeFactSection(original: string, section: FactSection | undefined, facts: string): string {
  const newline = LINE_BREAK.exec(original)?.[0] ?? "\n";
  const block = facts
    ? [OPEN_FACTS, PROGRESS_FACTS_HEADING, facts.replaceAll("\n", newline), CLOSE_FACTS, ""].join(newline)
    : "";
  if (section) return original.slice(0, section.start) + block + original.slice(section.end);
  if (!block) return original;
  const separator = original && !/[\r\n\u0085\u2028\u2029]$/u.test(original) ? newline : "";
  return original + separator + block;
}

export function appendFactSection(original: string, section: FactSection | undefined, fact: string): string {
  if (!section) return writeFactSection(original, undefined, `- ${fact}`);
  const newline = LINE_BREAK.exec(original)?.[0] ?? "\n";
  return original.slice(0, section.factsEnd) + `- ${fact}${newline}` + original.slice(section.factsEnd);
}
