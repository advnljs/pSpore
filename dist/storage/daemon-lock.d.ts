import type { PsporePaths } from "./home.js";
export interface DaemonLock {
    instanceId: string;
    release(): Promise<void>;
}
export declare class DaemonAlreadyRunningError extends Error {
    readonly pid: number;
    constructor(pid: number);
}
export declare function acquireDaemonLock(path: string, now?: Date): Promise<DaemonLock>;
export declare function writeEndpoint(path: string, value: {
    instanceId: string;
    socket: string;
    pid: number;
    state: string;
    startedAt: string;
    scheduled?: true;
}): Promise<void>;
/** Windows clients always discover the transport inside their selected private home. */
export declare function readEndpoint(paths: Pick<PsporePaths, "endpoint" | "socket">): Promise<{
    socket: string;
    state: string;
}>;
//# sourceMappingURL=daemon-lock.d.ts.map