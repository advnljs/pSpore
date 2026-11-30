import { type ChildProcessWithoutNullStreams } from "node:child_process";
import type { ResolvedShell } from "./shell-service.js";
export declare const WINDOWS_PTY_UNAVAILABLE = "PTY mode is unavailable on Windows. Use pipe mode for non-interactive commands.";
export declare const WINDOWS_PIPE_SYNTAX_GUIDELINES: readonly ["Use Windows PowerShell syntax by default. When configured for Command Prompt, use cmd.exe syntax."];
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