import { stopLegacyDaemon } from "./legacy-daemon.js";
import { SystemServiceManager } from "./system-service.js";
import { OnDemandService } from "./on-demand-service.js";
import { managedWorkspaceEnv, runManagedOnDemandDaemon } from "./on-demand-ownership.js";
export function createUserService(home, spec) {
    if (process.platform === "win32")
        return new OnDemandService(home, spec);
    return new SystemServiceManager({ home, beforeStart: () => stopLegacyDaemon(home) });
}
/** Interpret the launcher's private arguments and IPC before entering the shared Agent. */
export function runUserDaemon(home, args, run) {
    if (process.platform === "win32" && args.length === 1 && args[0] === "--scheduled")
        return run(home, true);
    if (args.length > 0)
        throw new Error("daemon does not accept positional arguments");
    const workspace = process.env[managedWorkspaceEnv];
    if (process.platform === "win32" && process.send && workspace) {
        delete process.env[managedWorkspaceEnv];
        return runManagedOnDemandDaemon(home, workspace, report => run(home, false, report));
    }
    return run(home);
}
//# sourceMappingURL=user-service.js.map