/**
 * A local PowerShell or batch script the agent runs for one task step that
 * needs a Windows capability the bundled Node does not have, such as Office
 * or WPS automation. The interpreter follows the file extension, and the
 * command built here is exactly what approval shows and the host executes.
 */
export interface WindowsScriptCall {
    readonly path: string;
    readonly args: readonly string[];
    readonly interpreter: "powershell" | "cmd";
    readonly command: string;
}
export declare const MAX_WINDOWS_SCRIPT_ARGS = 64;
export declare const MAX_WINDOWS_SCRIPT_ARG_CHARS = 4096;
/** Returns undefined when the input names no script, and throws for an invalid one. */
export declare function windowsScriptCall(input: Readonly<Record<string, unknown>>): WindowsScriptCall | undefined;
//# sourceMappingURL=windows-script.d.ts.map