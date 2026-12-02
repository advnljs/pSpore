import type { WindowsHostInterpreter } from "./windows-shell.js";
/** Inspect only the original text of an interactive request, before prompt expansions. */
export declare function explicitlyRequestedWindowsInterpreter(input: string): WindowsHostInterpreter | undefined;
export declare function windowsModelShell(input: Readonly<Record<string, unknown>>, currentUserInput?: string): "node" | "host-shell" | WindowsHostInterpreter;
//# sourceMappingURL=windows-model-shell.d.ts.map