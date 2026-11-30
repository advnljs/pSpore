import type { BrowserWindow } from "electron";
import type { DaemonBridge } from "./daemon-bridge.js";
/** Exercise the packaged renderer with an isolated profile and app-scoped input. */
export declare function runWindowsSmoke(target: BrowserWindow, bridge: DaemonBridge, directory: string, timeoutScale: number): Promise<void>;
//# sourceMappingURL=windows-smoke.d.ts.map