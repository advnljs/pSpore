import type { ReportAgentStartup } from "../daemon/daemon.js";
import { SystemServiceManager, type SystemServiceLaunchSpec } from "./system-service.js";
export type UserServiceStart = "automatic" | "desktop" | "start" | "enable";
export type UserService = Pick<SystemServiceManager, "unitName" | "stop" | "uninstall" | "status" | "logs"> & {
    ensureRunning(spec: SystemServiceLaunchSpec, start?: UserServiceStart): ReturnType<SystemServiceManager["ensureRunning"]>;
    restart(start?: "automatic" | "start"): Promise<void>;
};
export declare function createUserService(home: string, spec: SystemServiceLaunchSpec): UserService;
/** Interpret the launcher's private arguments and IPC before entering the shared Agent. */
export declare function runUserDaemon(home: string, args: readonly string[], run: (home: string, scheduled?: boolean, report?: ReportAgentStartup) => Promise<number>): Promise<number>;
//# sourceMappingURL=user-service.d.ts.map