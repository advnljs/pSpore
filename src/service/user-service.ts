import { stopLegacyDaemon } from "./legacy-daemon.js";
import { SystemServiceManager, type SystemServiceLaunchSpec } from "./system-service.js";
import { OnDemandService } from "./on-demand-service.js";

export type UserService = Pick<SystemServiceManager, "unitName" | "ensureRunning" | "restart" | "stop" | "uninstall" | "status" | "logs">;

export function createUserService(home: string, spec: SystemServiceLaunchSpec): UserService {
  if (process.platform === "win32") return new OnDemandService(home, spec);
  return new SystemServiceManager({ home, beforeStart: () => stopLegacyDaemon(home) });
}
