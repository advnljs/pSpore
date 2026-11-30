import { stopLegacyDaemon } from "./legacy-daemon.js";
import { SystemServiceManager } from "./system-service.js";
import { OnDemandService } from "./on-demand-service.js";
export function createUserService(home, spec) {
    if (process.platform === "win32")
        return new OnDemandService(home, spec);
    return new SystemServiceManager({ home, beforeStart: () => stopLegacyDaemon(home) });
}
//# sourceMappingURL=user-service.js.map