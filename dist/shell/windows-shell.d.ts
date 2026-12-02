import { type ChildProcessWithoutNullStreams } from "node:child_process";
import type { ResolvedShell } from "./shell-service.js";
export declare const WINDOWS_PTY_UNAVAILABLE = "PTY mode is unavailable on Windows. Use pipe mode for non-interactive commands.";
export declare const WINDOWS_PIPE_SYNTAX_GUIDELINES: readonly ["On Windows use the built-in Node tools first: list for directory inventories, read for text, document for Office/PDF, search for indexed content and edit for files.", "For other operations the shell tool defaults to the bundled Node runtime: pass JavaScript ES module source directly, with node: imports and process.cwd() for the working directory. Do not wrap it in node -e, PowerShell or cmd.", "Select host-shell only for an operation the Node runtime cannot perform or when the user explicitly requests that interpreter. State the reason and pass the command directly in the configured interpreter's syntax; do not nest shells."];
export declare function resolveWindowsShell(configured: string | undefined, env: NodeJS.ProcessEnv, validateExecutable: (path: string) => Promise<string>): Promise<ResolvedShell>;
export declare function windowsTaskkillPath(env: NodeJS.ProcessEnv): string;
export declare function spawnWindowsShell(shell: ResolvedShell, command: string, commandPath: string, cwd: string, baseEnv: NodeJS.ProcessEnv, envDelta: Readonly<Record<string, string>> | undefined, signal: AbortSignal | undefined): Promise<ChildProcessWithoutNullStreams>;
export declare function terminateWindowsTree(child: ChildProcessWithoutNullStreams, taskkillPath: string): Promise<void>;
export declare class CmdOutputDecoder {
    #private;
    write(chunk: Buffer): Buffer;
    end(): Buffer;
}
//# sourceMappingURL=windows-shell.d.ts.map