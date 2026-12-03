import type { ShellResult } from "./shell-service.js";
import type { WindowsHostInterpreter } from "./windows-shell.js";
/** Inspect only the original text of an interactive request, before prompt expansions. */
export declare function explicitlyRequestedWindowsInterpreter(input: string): WindowsHostInterpreter | undefined;
interface WindowsModelShellPlan {
    readonly interpreter: "node" | "host-shell" | WindowsHostInterpreter;
    readonly command?: string;
}
export declare function planWindowsModelShell(input: Readonly<Record<string, unknown>>, currentUserInput?: string): WindowsModelShellPlan;
export declare function windowsModelShell(input: Readonly<Record<string, unknown>>, currentUserInput?: string): WindowsModelShellPlan["interpreter"];
export declare function windowsNodeCommandHint(command: string, result: ShellResult): string | undefined;
export {};
//# sourceMappingURL=windows-model-shell.d.ts.map