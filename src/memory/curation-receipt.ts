const textChangeLabels = [
  ["whole", "whole entry replaced", "whole entries replaced"],
  ["edited", "entry edited in place", "entries edited in place"],
  ["appended", "supplement appended", "supplements appended"],
  ["editedAndAppended", "entry edited and supplemented", "entries edited and supplemented"],
  ["reformatted", "entry reformatted", "entries reformatted"],
] as const;

const changeLabels = [
  ...textChangeLabels,
  ["removed", "entry removed", "entries removed"],
  ["added", "entry added", "entries added"],
  ["metadata", "metadata update", "metadata updates"],
] as const;

export type CurationChangeCounts = Partial<Record<typeof changeLabels[number][0], number>>;
const unverifiedScope = ". Prior scope unverified.";

export function describeCurationChanges(counts: CurationChangeCounts): string | undefined {
  const removedAndAdded = Boolean(counts.removed && counts.added);
  if (!removedAndAdded && !textChangeLabels.some(([kind]) => counts[kind])) return undefined;
  const summary = changeLabels.flatMap(([kind, single, plural]) => {
    const count = counts[kind] ?? 0;
    return count ? [`${count} ${count === 1 ? single : plural}`] : [];
  }).join(", ");
  return counts.whole || removedAndAdded ? summary + unverifiedScope : summary;
}

/** Only runtime-defined labels and counts may reach the activity card as a receipt. */
export function verifiedCurationSummary(value: unknown, added: number, replaced: number, removed: number,
  metadata: number): string | undefined {
  if (typeof value !== "string" || value.length > 240) return undefined;
  const summary = value.endsWith(unverifiedScope) ? value.slice(0, -unverifiedScope.length) : value;
  const counts: CurationChangeCounts = {};
  let total = 0;
  for (const part of summary.split(", ")) {
    const match = /^([1-9]|[1-4][0-9]|50) (.+)$/.exec(part);
    if (!match) return undefined;
    const count = Number(match[1]);
    const action = changeLabels.find(([, single, plural]) => match[2] === (count === 1 ? single : plural));
    if (!action || counts[action[0]]) return undefined;
    counts[action[0]] = count;
    total += count;
  }
  if (total > 50 || total !== added + replaced + removed || (counts.added ?? 0) !== added
    || (counts.removed ?? 0) !== removed || (counts.metadata ?? 0) !== metadata) return undefined;
  return describeCurationChanges(counts) === value ? value : undefined;
}
