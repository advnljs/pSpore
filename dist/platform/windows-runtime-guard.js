import { createHash } from "node:crypto";
import { once } from "node:events";
import { realpath } from "node:fs/promises";
import { createServer } from "node:net";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { assertWindowsPrivateDirectory } from "./windows-private-storage.js";
/** Use the Windows kernel to release the guard when its owning process exits. */
export async function acquireWindowsRuntimeGuard(path, deadline, mode = "wait") {
    const pending = (cause) => new Error(`The pSpore Agent is still starting or stopping in ${dirname(dirname(path))}`, { cause });
    const remaining = () => deadline === undefined ? undefined : Math.ceil(deadline - performance.now());
    const timeout = remaining();
    if (timeout !== undefined && timeout <= 0)
        throw pending();
    const signal = timeout === undefined ? undefined : AbortSignal.timeout(timeout);
    try {
        await assertWindowsPrivateDirectory(dirname(path), signal);
    }
    catch (error) {
        if (signal?.aborted)
            throw pending(error);
        throw error;
    }
    const canonicalPath = join(await realpath(dirname(path)), basename(path)).toLowerCase();
    const name = createHash("sha256").update(canonicalPath).digest("hex");
    for (;;) {
        const beforeBind = remaining();
        if (beforeBind !== undefined && beforeBind <= 0)
            throw pending();
        const guard = createServer(socket => socket.destroy());
        try {
            // The first named-pipe instance is exclusive. The pipe carries no data.
            guard.listen({ path: `\\\\.\\pipe\\pspore-daemon-${name}`, exclusive: true });
            await once(guard, "listening");
            return () => new Promise((resolve, reject) => {
                guard.close(error => error ? reject(error) : resolve());
            });
        }
        catch (error) {
            const afterBind = remaining();
            if (mode === "try" || afterBind === undefined ||
                !(error instanceof Error && "code" in error && error.code === "EADDRINUSE"))
                throw error;
            if (afterBind <= 0)
                throw pending(error);
            await delay(Math.min(250, afterBind));
        }
    }
}
//# sourceMappingURL=windows-runtime-guard.js.map