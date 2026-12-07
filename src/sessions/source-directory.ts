import type { PreparedBm25Document } from "../memory/bm25.js";
import { tokenize } from "../memory/tokenizer.js";

type DirectorySource = {
  role: "user" | "assistant";
  position: number;
  digest: string;
  document: PreparedBm25Document;
};

const PREVIEW_WINDOWS = 48;

/** Choose one useful landmark per part of the active conversation. */
export function chooseDirectorySources<T extends DirectorySource>(sources: readonly T[], limit: number): T[] {
  const representative = new Map<string, T>();
  for (const source of sources) {
    const previous = representative.get(source.digest);
    if (!previous || (previous.role === "assistant" && source.role === "user")) representative.set(source.digest, source);
  }
  const unique = sources.filter((source) => representative.get(source.digest) === source);
  if (unique.length <= limit) return unique;

  const first = unique.find((source) => source.role === "user") ?? unique[0]!;
  const rest = unique.filter((source) => source !== first);
  const selected = [first];
  const intervals = limit - 1;
  for (let part = 0; part < intervals; part++) {
    const start = Math.floor(part * rest.length / intervals);
    const end = Math.floor((part + 1) * rest.length / intervals);
    const interval = rest.slice(start, end);
    const users = interval.filter((source) => source.role === "user");
    const midpoint = (interval[0]!.position + interval.at(-1)!.position) / 2;
    const best = mostInformative(users.length > 0 ? users : interval, midpoint);
    if (best) selected.push(best);
  }
  return selected.sort((left, right) => left.position - right.position);
}

function mostInformative<T extends DirectorySource>(sources: readonly T[], midpoint: number): T | undefined {
  let best: T | undefined;
  let bestScore = -1;
  for (const source of sources) {
    const unique = source.document.frequencies.size;
    // Reward varied wording and discount repeated filler. Cap the benefit of sheer length.
    const score = Math.min(unique, 32) * Math.pow(unique / Math.max(1, source.document.length), 0.25);
    if (score > bestScore || (score === bestScore && best && Math.abs(source.position - midpoint) < Math.abs(best.position - midpoint))) {
      best = source;
      bestScore = score;
    }
  }
  return best;
}

/** Point to a contiguous passage with distinctive wording, using bounded work per preview. */
export function directoryExcerptOffset(text: string, document: PreparedBm25Document, length: number): number {
  const last = text.length - length;
  if (last <= 0) return 0;
  const windows = Math.min(PREVIEW_WINDOWS, Math.ceil(last / (length / 2)) + 1);
  let bestOffset = 0;
  let bestScore = -1;
  for (let window = 0; window < windows; window++) {
    const offset = Math.floor(window * last / (windows - 1));
    const start = offset === last ? last : nearbyWordStart(text, offset);
    const distinct = new Set(tokenize(text.slice(start, start + length)));
    let score = 0;
    for (const term of distinct) {
      const frequency = document.frequencies.get(term);
      // A partial word at an excerpt edge does not count as a distinctive term.
      if (frequency) score += 1 / Math.sqrt(frequency);
    }
    if (score > bestScore) {
      bestOffset = start;
      bestScore = score;
    }
  }
  return bestOffset;
}

function nearbyWordStart(text: string, offset: number): number {
  const lower = Math.max(0, offset - 24);
  const nearby = text.slice(lower, offset);
  const line = nearby.lastIndexOf("\n");
  if (line >= 0) return lower + line + 1;
  const boundary = nearby.search(/\s\S*$/u);
  return boundary >= 0 ? lower + boundary + 1 : offset;
}
