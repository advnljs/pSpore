import type { WindowsHostInterpreter } from "./windows-shell.js";
interface WindowsProcessQuery {
    readonly interpreter: WindowsHostInterpreter;
    readonly command: string;
}
/** Only compile local process queries with known arguments and pipeline stages. */
export declare function windowsProcessQuery(command: string): WindowsProcessQuery | undefined;
export {};
//# sourceMappingURL=windows-process-query.d.ts.map