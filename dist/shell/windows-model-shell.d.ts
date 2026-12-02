import type { ShellResult } from "./shell-service.js";
import type { WindowsHostInterpreter } from "./windows-shell.js";
/** Inspect only the original text of an interactive request, before prompt expansions. */
export declare function explicitlyRequestedWindowsInterpreter(input: string): WindowsHostInterpreter | undefined;
export declare function windowsModelShell(input: Readonly<Record<string, unknown>>, currentUserInput?: string): "node" | "host-shell" | WindowsHostInterpreter;
export declare function windowsNodeCommandHint(command: string, result: ShellResult): string | undefined;
//# sourceMappingURL=windows-model-shell.d.ts.map