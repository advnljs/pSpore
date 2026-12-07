// Scan original lines before callers compact whitespace or truncate to a token budget.
const PEM_START = /-----BEGIN [A-Z0-9 ]*(?:PRIVATE KEY|PUBLIC KEY|CERTIFICATE|PGP (?:PRIVATE KEY|MESSAGE)|OPENSSH KEY)[A-Z0-9 ]*-----/i;
const PEM_END = /-----END [A-Z0-9 ]*(?:PRIVATE KEY|PUBLIC KEY|CERTIFICATE|PGP (?:PRIVATE KEY|MESSAGE)|OPENSSH KEY)[A-Z0-9 ]*-----/i;
const SECRET_ASSIGNMENT = /(?:^|[^\p{L}\p{N}_-])(?:[\p{L}\p{N}_-]*(?:api[ _-]?key|(?:private|signing|ssh|encryption)[ _-]?key|password|passwd|passphrase|credentials?|client[ _-]?secret|secret[ _-]?(?:key|token)|access[ _-]?(?:key(?:[ _-]?id)?|token)|(?:refresh|auth|session|bot|github|gitlab|discord|slack|npm)[ _-]?token|webhook[ _-]?secret)|secret|authorization|proxy[ _-]?authorization|x[ _-]?auth[ _-]?token|(?:set[ _-]?)?cookie|sessionid|密码|口令|令牌|密钥|凭据)["'`”’」』»›]*[ \t]*(?:[:=：＝])[^\S\r\n]*/iu;
const BARE_TOKEN_ASSIGNMENT = /(?:^|[^\p{L}\p{N}_-])token["'`”’」』»›]*[ \t]*[:=：＝][^\S\r\n]*/iu;
const SECRET_SIGNATURES = [
    /\b(?:password|passphrase|api key|access token)\s+(?:is|was)\s+["'`][^"'\s`]+["'`]/i,
    /\b(?:sk-(?:proj-|svcacct-|ant-api\d+-)?[A-Za-z0-9_-]{16,}|rk_(?:live|test)_[A-Za-z0-9]{16,}|sk_(?:live|test)_[A-Za-z0-9]{16,})\b/,
    /\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|glpat-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{12,}|npm_[A-Za-z0-9]{16,}|pypi-[A-Za-z0-9_-]{16,})\b/,
    /\b(?:A(?:KIA|SIA)[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{35}|eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,})\b/,
    /\b(?:Bearer|Basic)[ \t]+(?!(?:authentication|authorization|credentials|tokens?|headers?|scheme)\b)[A-Za-z0-9+/_~.-]{12,}={0,2}(?![A-Za-z0-9+/_~.-])/i,
    /(?:\b[a-z][a-z0-9+.-]*:)?\/\/[^\s/@:]+:[^\s/@]+@[^\s/]+/i,
    /[A-Za-z0-9+/_-]{256,}={0,2}/,
];
export const MEMORY_REDACTION = "[Credential-like memory omitted]";
const LINE_BREAK = /\r\n|[\r\n\u0085\u2028\u2029]/u;
const LINE_PARTS = new RegExp(`(${LINE_BREAK.source})`, "u");
const INLINE_CREDENTIAL_CONTEXT = /\b(?:passwords?|passphrases?|passwd|credentials?|secrets?|tokens?|authorization|cookies?|(?:api|private|signing|ssh|encryption)[ _-]?keys?)\b|密码|口令|令牌|密钥|凭据/iu;
export function splitMemoryLines(text) {
    return text.split(LINE_BREAK);
}
export function filterMemoryText(text, options = {}) {
    return filterLines(text, options.preserveLineNumbers ?? false, false);
}
/** Retain independently delimited prose only in read-only transcript evidence. */
export function filterEvidenceText(text) {
    return filterLines(text, false, true);
}
function filterLines(text, preserveLineNumbers, recoverEvidence) {
    const parts = text.split(LINE_PARTS);
    let inPem = false;
    let pendingIndent;
    let blockIndent;
    let terminator;
    const classifyLine = (body) => {
        const trimmed = body.trim();
        if (inPem || PEM_START.test(body)) {
            inPem = !PEM_END.test(body);
            pendingIndent = undefined;
            return "blocked";
        }
        if (terminator !== undefined) {
            if (terminator.length === 1 ? hasClosingQuote(body, terminator) : trimmed.startsWith(terminator))
                terminator = undefined;
            return "blocked";
        }
        if (blockIndent !== undefined) {
            if (!trimmed || indentation(body) > blockIndent)
                return "blocked";
            blockIndent = undefined;
        }
        const assignment = SECRET_ASSIGNMENT.exec(body) ?? BARE_TOKEN_ASSIGNMENT.exec(body);
        const assignmentValue = assignment && body.slice(assignment.index + assignment[0].length).trim();
        if (pendingIndent !== undefined || assignment) {
            const continuation = pendingIndent !== undefined;
            if (continuation && !trimmed)
                return "blocked";
            const indent = assignment ? indentation(body) : pendingIndent ?? 0;
            const value = assignmentValue ?? trimmed;
            const isIndentedValue = !assignment && indentation(body) > indent;
            pendingIndent = !value || value.endsWith("\\") || /^(?:Bearer|Basic|Digest)$/i.test(value) ? indent : undefined;
            const fence = /^(?:`{3,}|~{3,})/.exec(value)?.[0];
            const multiline = /^[|>][0-9+-]*(?:\s.*)?$/.test(value);
            const quote = QUOTE_PAIRS[value[0] ?? ""];
            if (fence)
                terminator = fence;
            else if (quote && !hasClosingQuote(value.slice(1), quote))
                terminator = quote;
            else if (pendingIndent === undefined && (multiline || isIndentedValue))
                blockIndent = indent;
            return continuation || pendingIndent !== undefined || terminator !== undefined || blockIndent !== undefined ? "blocked" : "inline";
        }
        return SECRET_SIGNATURES.some((pattern) => pattern.test(body)) ? "inline" : "keep";
    };
    const filtered = [];
    for (let index = 0; index < parts.length; index += 2) {
        const body = parts[index] ?? "";
        const ending = parts[index + 1] ?? "";
        const kind = classifyLine(body);
        if (kind === "keep")
            filtered.push(body, ending);
        else if (preserveLineNumbers)
            filtered.push(body ? MEMORY_REDACTION : "", ending);
        else if (recoverEvidence && kind === "inline") {
            const prose = separatedEvidence(body);
            if (prose)
                filtered.push(prose, ending);
        }
    }
    return filtered.join("");
}
function separatedEvidence(body) {
    const assignment = [SECRET_ASSIGNMENT.exec(body), BARE_TOKEN_ASSIGNMENT.exec(body)]
        .filter((hit) => hit !== null).sort((left, right) => left.index - right.index)[0];
    const assignmentStart = assignment ? assignment.index + assignmentBoundary(assignment[0]) : Infinity;
    const signatureStart = Math.min(...SECRET_SIGNATURES.map((pattern) => pattern.exec(body)?.index ?? Infinity));
    const start = Math.min(assignmentStart, signatureStart);
    if (!Number.isFinite(start))
        return "";
    const preceding = body.slice(0, start);
    const leading = proseBoundary(preceding);
    const before = preceding.slice(0, leading.end).trim();
    let after = "";
    // Unquoted values and recognizable signatures may be followed by other pieces
    // of the same credential. A balanced quoted assignment supplies an end boundary.
    if (assignment && assignmentStart <= signatureStart && leading.balanced) {
        const value = body.slice(assignment.index + assignment[0].length);
        const quote = QUOTE_PAIRS[value[0] ?? ""];
        if (quote) {
            const end = closingQuoteIndex(value, quote, 1);
            if (end >= 0) {
                const tail = value.slice(end + 1);
                const separator = /^[ \t]*(?:[.!?][ \t]+|[。！？][ \t]*)/u.exec(tail);
                if (separator) {
                    const following = tail.slice(separator[0].length);
                    after = following.slice(0, proseBoundary(following).end).trim();
                }
            }
        }
    }
    // A second credential may be mentioned in prose instead of assigned a value.
    return [before, after].filter((part) => part && !INLINE_CREDENTIAL_CONTEXT.test(part) && filterMemoryText(part) === part).join("\n");
}
function assignmentBoundary(assignment) {
    const leading = /^[^\p{L}\p{N}_-]/u.exec(assignment)?.[0];
    if (!leading)
        return 0;
    const closing = QUOTE_PAIRS[leading];
    const label = assignment.replace(/[ \t]*[:=：＝][^\S\r\n]*$/u, "").trimEnd();
    return closing && label.length > 1 && label.endsWith(closing) ? 0 : leading.length;
}
const QUOTE_PAIRS = {
    '"': '"', "'": "'", "`": "`", "“": "”", "‘": "’", "「": "」", "『": "』", "«": "»", "‹": "›", "„": "“",
};
function proseBoundary(text) {
    let end = 0;
    for (let index = 0; index < text.length; index += 1) {
        const character = text[index];
        const quote = QUOTE_PAIRS[character];
        if (quote && (character !== "'" || index === 0 || /[^\p{L}\p{N}]/u.test(text[index - 1]))) {
            const close = closingQuoteIndex(text, quote, index + 1);
            if (close < 0)
                return { end, balanced: false };
            index = close;
            continue;
        }
        if (/[。！？]/u.test(character) || (/[.!?]/u.test(character) && (index + 1 === text.length || /[ \t]/u.test(text[index + 1])))) {
            end = index + 1;
        }
    }
    return { end, balanced: true };
}
function indentation(line) {
    return /^[ \t]*/.exec(line)?.[0].length ?? 0;
}
function hasClosingQuote(line, quote) {
    return closingQuoteIndex(line, quote, 0) >= 0;
}
function closingQuoteIndex(line, quote, start) {
    let escaped = false;
    for (let index = start; index < line.length; index += 1) {
        const character = line[index];
        if (character === quote && !escaped)
            return index;
        escaped = !escaped && character === "\\";
    }
    return -1;
}
//# sourceMappingURL=memory-privacy.js.map