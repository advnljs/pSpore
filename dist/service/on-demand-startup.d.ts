import type { ReportAgentStartup } from "../daemon/daemon.js";
declare const STARTUP_PROGRESS = "pspore:startup-progress";
declare const phases: readonly ["load-modules", "initialize-home", "acquire-lock", "load-model-runtime", "restore-sessions", "publish-endpoint"];
type ManagedStartupPhase = typeof phases[number];
interface StartupProgressMessage {
    type: typeof STARTUP_PROGRESS;
    phase: ManagedStartupPhase;
    loadedModules?: number;
}
export declare function isStartupProgress(message: unknown): message is StartupProgressMessage;
/** Only evidence from the owned process can move the startup deadline. */
export declare function createAgentStartupDeadline(startedAt: number, idleMs: number, maximumMs: number): {
    readonly deadline: number;
    readonly stage: string | undefined;
    observe(message: StartupProgressMessage, receivedAt: number): void;
};
/** Report real file loads without a heartbeat thread or another process. */
export declare function reportManagedAgentStartup<T>(send: (message: StartupProgressMessage) => void, reportLine: (message: string) => void, run: (report: ReportAgentStartup) => Promise<T>): Promise<T>;
export {};
//# sourceMappingURL=on-demand-startup.d.ts.map