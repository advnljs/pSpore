/** Only errors from the host API carry this signal. Text written by shell commands is untrusted. */
export function explainHostAccessError(tool, error) {
    if (!(error instanceof Error) || !("code" in error) || !("syscall" in error)
        || typeof error.syscall !== "string" || !["EACCES", "EPERM"].includes(String(error.code)))
        return undefined;
    const target = "path" in error && typeof error.path === "string" ? error.path : undefined;
    const operation = target ? `${error.syscall} ${JSON.stringify(target)}` : error.syscall;
    const message = `${tool}: the operating system denied ${operation} (${error.code}). `
        + "Report the blocked operation and any results already obtained. Use an approved privileged operation only when available for this task; changing shells does not grant access.";
    return Object.assign(new Error(message, { cause: error }), { code: error.code, syscall: error.syscall, path: target });
}
//# sourceMappingURL=host-access-error.js.map