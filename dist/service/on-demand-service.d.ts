import type { SystemServiceEnsureResult, SystemServiceLaunchSpec, SystemServiceStatus } from "./system-service.js";
/** Per-user, on-demand service. The current installation supplies the launch spec on every invocation. */
export declare class OnDemandService {
    #private;
    readonly unitName = "pSpore (on demand)";
    constructor(home: string, launch: SystemServiceLaunchSpec);
    ensureRunning(spec: SystemServiceLaunchSpec): Promise<SystemServiceEnsureResult>;
    status(): Promise<SystemServiceStatus>;
    stop(): Promise<void>;
    restart(): Promise<void>;
    uninstall(): Promise<void>;
    logs(lines?: number): Promise<string>;
}
//# sourceMappingURL=on-demand-service.d.ts.map