export function renderCuratedMemory(content) {
    const { managed } = inspectMemory(content);
    if (!managed.length)
        return content;
    const parts = [];
    let offset = 0;
    for (const { fact, start, end, finalEol } of managed) {
        parts.push(content.slice(offset, start), `- ${fact}${finalEol}`);
        offset = end;
    }
    parts.push(content.slice(offset));
    return parts.join("");
}
export function inspectMemory(content, exactFact) {
    const lines = content.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    const managed = [];
    const facts = new Map();
    let hasExactFact = false;
    let offset = 0;
    let fence = "";
    let inEntries = false;
    let insertionPoint;
    for (const [index, line] of lines.entries()) {
        const start = offset;
        offset += line.length;
        const body = line.replace(/\r?\n$/, "");
        const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(body);
        if (fence) {
            const closing = fenceMatch?.[1];
            if (closing && closing[0] === fence[0] && closing.length >= fence.length && !fenceMatch[2]?.trim()) {
                fence = "";
                if (inEntries)
                    insertionPoint = offset;
            }
            continue;
        }
        if (fenceMatch?.[1]) {
            // Insert above an unfinished fence when it occurs in the Entries section.
            if (inEntries)
                insertionPoint = start;
            fence = fenceMatch[1];
            continue;
        }
        if (/^ {0,3}#{1,2}(?:[ \t]|$)/.test(body)) {
            inEntries = /^ {0,3}##[ \t]+Entries(?:[ \t]+#+)?[ \t]*$/.test(body);
        }
        if (inEntries)
            insertionPoint = offset;
        const bullet = /^\s*-\s+(.+)$/.exec(body)?.[1];
        if (bullet === undefined)
            continue;
        const annotated = /^(.*) _\(sources: (`[^`]+`(?:, `[^`]+`)*)\)_[ \t]*$/.exec(bullet);
        const fact = annotated?.[1] ?? bullet;
        const key = normalizeFactForDedup(fact);
        facts.set(key, (facts.get(key) ?? 0) + 1);
        const markerLine = lines[index + 1] ?? "";
        const id = /^[ \t]+<!-- pSpore-memory-entry:([a-f0-9]{64}) -->[ \t]*(?:\r?\n)?$/.exec(markerLine)?.[1];
        const sourceText = id && body.startsWith("- ") ? annotated?.[2] : undefined;
        if (exactFact !== undefined && (sourceText ? fact : bullet).trim() === exactFact)
            hasExactFact = true;
        if (id && sourceText) {
            const sources = sourceText.slice(1, -1).split("`, `");
            managed.push({
                id,
                fact,
                sources,
                start,
                end: offset + markerLine.length,
                eol: line.slice(body.length),
                finalEol: /\r?\n$/.exec(markerLine)?.[0] ?? "",
            });
        }
    }
    if (!fence && inEntries)
        insertionPoint = content.length;
    return { managed, facts, hasExactFact, insertionPoint, openFence: Boolean(fence) };
}
export function normalizeFactForDedup(value) {
    return value.normalize("NFKC").toLocaleLowerCase("und").replace(/\s+/g, " ").trim().replace(/[。.!！?？]+$/g, "").trimEnd();
}
//# sourceMappingURL=curated-memory.js.map