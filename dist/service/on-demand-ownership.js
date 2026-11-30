import { once } from "node:events";
import { join } from "node:path";
import { acquireWindowsRuntimeGuard } from "../platform/windows-runtime-guard.js";
import { psporePaths } from "../storage/home.js";
export const managedWorkspaceEnv = "PSPORE_ON_DEMAND_WORKSPACE";
export const startupClaim = "pspore:startup-claim";
export const startupPermit = "pspore:startup-permit";
const startupAdopt = "pspore:startup-adopt";
const startupAdopted = "pspore:startup-adopted";
export function agentStartupGuardPath(run) {
    return join(run, "on-demand-child-start.lock");
}
/** Transfer an authenticated, ready Agent out of the launcher's temporary ownership. */
export async function adoptOnDemandChild(child, signal) {
    if (!child.connected)
        throw new Error("The pSpore Agent exited before it could finish starting");
    const wait = new AbortController();
    const cancelled = AbortSignal.any([signal, wait.signal]);
    const adopted = once(child, "message", { signal: cancelled });
    const disconnected = once(child, "disconnect", { signal: cancelled }).then(() => {
        throw new Error("The pSpore Agent disconnected before completing startup");
    });
    try {
        const sent = new Promise((_, reject) => {
            child.send(startupAdopt, error => { if (error)
                reject(error); });
        });
        const [message] = await Promise.race([adopted, disconnected, sent]);
        if (message !== startupAdopted)
            throw new Error("Invalid pSpore Agent startup acknowledgement");
    }
    finally {
        wait.abort();
    }
}
/** The launcher holds its guard until a ready Agent has accepted the transfer. */
export async function runManagedOnDemandDaemon(home, workspace, run) {
    if (!process.send || !process.connected)
        throw new Error("The pSpore Agent launcher is no longer available");
    const abandon = () => process.exit(1);
    process.once("disconnect", abandon);
    let release;
    let closing;
    const closeGuard = () => closing ??= release?.() ?? Promise.resolve();
    const adopt = (message) => {
        if (message !== startupAdopt)
            return abandon();
        void closeGuard().then(() => {
            process.off("disconnect", abandon);
            if (process.connected)
                process.send?.(startupAdopted, () => {
                    if (process.connected)
                        process.disconnect?.();
                });
        }).catch(abandon);
    };
    try {
        release = await acquireWindowsRuntimeGuard(agentStartupGuardPath(psporePaths(home).run));
        // Only a launcher that still owns its guard can let this child enter the workspace.
        const permit = once(process, "message");
        process.send(startupClaim, error => { if (error)
            abandon(); });
        const [message] = await permit;
        if (message !== startupPermit)
            throw new Error("Invalid pSpore Agent startup permission");
        process.once("message", adopt);
        process.chdir(workspace);
        return await run();
    }
    finally {
        process.off("disconnect", abandon);
        process.off("message", adopt);
        if (process.connected)
            process.disconnect?.();
        await closeGuard();
    }
}
//# sourceMappingURL=on-demand-ownership.js.map