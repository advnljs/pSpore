import type { PsporePaths } from "../storage/home.js";
import type { SystemServiceLaunchSpec } from "./system-service.js";
export interface WindowsLogonTaskState {
    name: string;
    enabled: boolean;
    wasEnabled: boolean;
    running: boolean;
    lastResult: number;
    matchesLaunch: boolean;
}
/**
 * A per-home opt-in marker avoids invoking Task Scheduler on the normal
 * portable/on-demand path. The scheduler's registered definition is authoritative.
 */
export declare class WindowsLogonTask {
    #private;
    constructor(paths: PsporePaths, launch: SystemServiceLaunchSpec);
    status(): Promise<WindowsLogonTaskState | undefined>;
    enable(launch: SystemServiceLaunchSpec, options?: {
        runNow?: boolean;
    }): Promise<WindowsLogonTaskState>;
    start(): Promise<WindowsLogonTaskState | undefined>;
    disable(discover?: boolean): Promise<WindowsLogonTaskState | undefined>;
    stop(restoreEnabled: boolean): Promise<void>;
    restoreEnabled(): Promise<void>;
    remove(): Promise<void>;
}
//# sourceMappingURL=windows-logon-task.d.ts.map