import type { SystemServiceEnsureResult, SystemServiceLaunchSpec, SystemServiceStatus } from "./system-service.js";
import type { UserServiceStart } from "./user-service.js";
/** A per-user Agent started on demand or by an explicitly registered Windows login task. */
export declare class OnDemandService {
    #private;
    readonly unitName = "pSpore (on demand)";
    constructor(home: string, launch: SystemServiceLaunchSpec);
    ensureRunning(spec: SystemServiceLaunchSpec, start?: UserServiceStart): Promise<SystemServiceEnsureResult>;
    status(): Promise<SystemServiceStatus>;
    stop(): Promise<void>;
    restart(start?: "automatic" | "start"): Promise<void>;
    uninstall(): Promise<void>;
    logs(lines?: number): Promise<string>;
}
//# sourceMappingURL=on-demand-service.d.ts.map