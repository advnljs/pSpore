// Scan original lines before callers compact whitespace or truncate to a token budget.
const PEM_START = /-----BEGIN [A-Z0-9 ]*(?:PRIVATE KEY|PUBLIC KEY|CERTIFICATE|PGP (?:PRIVATE KEY|MESSAGE)|OPENSSH KEY)[A-Z0-9 ]*-----/i;
const PEM_END = /-----END [A-Z0-9 ]*(?:PRIVATE KEY|PUBLIC KEY|CERTIFICATE|PGP (?:PRIVATE KEY|MESSAGE)|OPENSSH KEY)[A-Z0-9 ]*-----/i;
const SECRET_ASSIGNMENT = /(?:^|[^\p{L}\p{N}_-])(?:[\p{L}\p{N}_-]*(?:api[ _-]?key|(?:private|signing|ssh|encryption)[ _-]?key|password|passwd|passphrase|client[ _-]?secret|secret[ _-]?(?:key|token)|access[ _-]?(?:key(?:[ _-]?id)?|token)|(?:refresh|auth|session|bot|github|gitlab|discord|slack|npm)[ _-]?token|webhook[ _-]?secret)|secret|authorization|proxy[ _-]?authorization|x[ _-]?auth[ _-]?token|(?:set[ _-]?)?cookie|sessionid|密码|口令|令牌|密钥|凭据)["'`]*[ \t]*(?:[:=：])[^\S\r\n]*/iu;
const BARE_TOKEN_ASSIGNMENT = /(?:^|[^\p{L}\p{N}_-])token["'`]*[ \t]*[:=：][^\S\r\n]*/iu;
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
export function splitMemoryLines(text) {
    return text.split(LINE_BREAK);
}
export function filterMemoryText(text, options = {}) {
    const parts = text.split(LINE_PARTS);
    let inPem = false;
    let pendingIndent;
    let blockIndent;
    let terminator;
    const keepLine = (body) => {
        const trimmed = body.trim();
        if (inPem || PEM_START.test(body)) {
            inPem = !PEM_END.test(body);
            pendingIndent = undefined;
            return false;
        }
        if (terminator !== undefined) {
            if (terminator.length === 1 ? hasClosingQuote(body, terminator) : trimmed.startsWith(terminator))
                terminator = undefined;
            return false;
        }
        if (blockIndent !== undefined) {
            if (!trimmed || indentation(body) > blockIndent)
                return false;
            blockIndent = undefined;
        }
        const assignment = SECRET_ASSIGNMENT.exec(body) ?? BARE_TOKEN_ASSIGNMENT.exec(body);
        const assignmentValue = assignment && body.slice(assignment.index + assignment[0].length).trim();
        if (pendingIndent !== undefined || assignment) {
            if (pendingIndent !== undefined && !trimmed)
                return false;
            const indent = assignment ? indentation(body) : pendingIndent ?? 0;
            const value = assignmentValue ?? trimmed;
            const isIndentedValue = !assignment && indentation(body) > indent;
            pendingIndent = !value || value.endsWith("\\") || /^(?:Bearer|Basic|Digest)$/i.test(value) ? indent : undefined;
            const fence = /^(?:`{3,}|~{3,})/.exec(value)?.[0];
            const multiline = /^[|>][0-9+-]*(?:\s.*)?$/.test(value);
            const quote = /^["']/.exec(value)?.[0];
            if (fence)
                terminator = fence;
            else if (quote && !hasClosingQuote(value.slice(1), quote))
                terminator = quote;
            else if (pendingIndent === undefined && (multiline || isIndentedValue))
                blockIndent = indent;
            return false;
        }
        return !SECRET_SIGNATURES.some((pattern) => pattern.test(body));
    };
    const filtered = [];
    for (let index = 0; index < parts.length; index += 2) {
        const body = parts[index] ?? "";
        const ending = parts[index + 1] ?? "";
        if (keepLine(body))
            filtered.push(body, ending);
        else if (options.preserveLineNumbers)
            filtered.push(body ? MEMORY_REDACTION : "", ending);
    }
    return filtered.join("");
}
function indentation(line) {
    return /^[ \t]*/.exec(line)?.[0].length ?? 0;
}
function hasClosingQuote(line, quote) {
    let escaped = false;
    for (const character of line) {
        if (character === quote && !escaped)
            return true;
        escaped = !escaped && character === "\\";
    }
    return false;
}
//# sourceMappingURL=memory-privacy.js.map