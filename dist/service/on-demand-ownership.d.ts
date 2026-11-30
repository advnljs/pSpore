import type { ChildProcess } from "node:child_process";
import type { ReportAgentStartup } from "../daemon/daemon.js";
export declare const managedWorkspaceEnv = "PSPORE_ON_DEMAND_WORKSPACE";
export declare const startupClaim = "pspore:startup-claim";
export declare const startupPermit = "pspore:startup-permit";
export declare const startupContended = "pspore:startup-contended";
export declare function agentStartupGuardPath(run: string): string;
/** Transfer an authenticated, ready Agent out of the launcher's temporary ownership. */
export declare function adoptOnDemandChild(child: ChildProcess, signal: AbortSignal): Promise<void>;
/** The launcher holds its guard until a ready Agent has accepted the transfer. */
export declare function runManagedOnDemandDaemon(home: string, workspace: string, run: (report: ReportAgentStartup) => Promise<number>): Promise<number>;
//# sourceMappingURL=on-demand-ownership.d.ts.map