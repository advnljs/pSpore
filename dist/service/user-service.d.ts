import { SystemServiceManager, type SystemServiceLaunchSpec } from "./system-service.js";
export type UserService = Pick<SystemServiceManager, "unitName" | "ensureRunning" | "restart" | "stop" | "uninstall" | "status" | "logs">;
export declare function createUserService(home: string, spec: SystemServiceLaunchSpec): UserService;
//# sourceMappingURL=user-service.d.ts.map