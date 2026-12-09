/**
 * A local PowerShell or batch script the agent runs for one task step that
 * needs a Windows capability the bundled Node does not have, such as Office
 * or WPS automation. The interpreter follows the file extension. Approval
 * shows the invocation; the host runs it inside a launcher that only turns a
 * Windows refusal into a failed exit.
 */
export interface WindowsScriptCall {
    readonly path: string;
    readonly args: readonly string[];
    readonly interpreter: "powershell" | "cmd";
    /** The script and its arguments, as approval shows them. */
    readonly command: string;
    /** What the host runs. */
    readonly launch: string;
}
/**
 * PowerShell reports a script that execution policy (or a signature check)
 * blocks as an error but still finishes with exit code 0. Say who refused and
 * fail, so a refusal is never read as the script's own result.
 */
export declare const WINDOWS_SCRIPT_REFUSED = "Windows refused to run the script:";
export declare const MAX_WINDOWS_SCRIPT_ARGS = 64;
export declare const MAX_WINDOWS_SCRIPT_ARG_CHARS = 4096;
/** Returns undefined when the input names no script, and throws for an invalid one. */
export declare function windowsScriptCall(input: Readonly<Record<string, unknown>>): WindowsScriptCall | undefined;
//# sourceMappingURL=windows-script.d.ts.map