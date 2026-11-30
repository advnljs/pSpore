import { registerHooks } from "node:module";
const STARTUP_PROGRESS = "pspore:startup-progress";
const MODULE_REPORT_INTERVAL_MS = 5_000;
const phases = [
    "load-modules",
    "initialize-home",
    "acquire-lock",
    "load-model-runtime",
    "restore-sessions",
    "publish-endpoint",
];
const phaseLabels = {
    "load-modules": "loading Agent modules",
    "initialize-home": "initializing private home",
    "acquire-lock": "acquiring the Agent lock",
    "load-model-runtime": "loading the model runtime",
    "restore-sessions": "restoring sessions",
    "publish-endpoint": "publishing the local endpoint",
};
export function isStartupProgress(message) {
    return typeof message === "object" && message !== null &&
        "type" in message && message.type === STARTUP_PROGRESS &&
        "phase" in message && phases.some(phase => phase === message.phase) &&
        (!("loadedModules" in message) ||
            (typeof message.loadedModules === "number" && Number.isSafeInteger(message.loadedModules) && message.loadedModules > 0));
}
/** Only evidence from the owned process can move the startup deadline. */
export function createAgentStartupDeadline(startedAt, idleMs, maximumMs) {
    let deadline = startedAt + idleMs;
    let phaseIndex = -1;
    let loadedModules = 0;
    return {
        get deadline() { return deadline; },
        get stage() {
            const phase = phases[phaseIndex];
            return phase ? phaseLabels[phase] : undefined;
        },
        observe(message, receivedAt) {
            if (receivedAt >= deadline)
                return;
            const nextPhase = phases.indexOf(message.phase);
            const nextCount = message.loadedModules ?? loadedModules;
            if (nextPhase < phaseIndex || nextCount < loadedModules ||
                (nextPhase === phaseIndex && nextCount === loadedModules))
                return;
            phaseIndex = nextPhase;
            loadedModules = nextCount;
            deadline = Math.min(startedAt + maximumMs, receivedAt + idleMs);
        },
    };
}
/** Report real file loads without a heartbeat thread or another process. */
export async function reportManagedAgentStartup(send, reportLine, run) {
    let phase = "load-modules";
    let loadedModules = 0;
    let lastReport = performance.now();
    let hooks = registerHooks({
        load(url, context, nextLoad) {
            const loaded = nextLoad(url, context);
            if (url.startsWith("file:") && loaded.source != null) {
                loadedModules += 1;
                const now = performance.now();
                if (now - lastReport >= MODULE_REPORT_INTERVAL_MS) {
                    lastReport = now;
                    send({ type: STARTUP_PROGRESS, phase, loadedModules });
                }
            }
            return loaded;
        },
    });
    const stopTrackingModules = () => {
        hooks?.deregister();
        hooks = undefined;
    };
    const report = (nextPhase) => {
        phase = nextPhase;
        const at = new Date().toISOString();
        const modules = loadedModules > 0 ? ` (${loadedModules} module loads)` : "";
        reportLine(`${at} pSpore Agent startup: ${phaseLabels[phase]}${modules}\n`);
        send({ type: STARTUP_PROGRESS, phase, ...(loadedModules === 0 ? {} : { loadedModules }) });
        if (phase === "publish-endpoint")
            stopTrackingModules();
    };
    try {
        report(phase);
        return await run(report);
    }
    finally {
        stopTrackingModules();
    }
}
//# sourceMappingURL=on-demand-startup.js.map