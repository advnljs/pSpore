import { once } from "node:events";
import { chmod, lstat, unlink } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { connectWindowsLocalTransport, listenWindowsLocalTransport } from "./windows-local-transport.js";
import { windowsStorageVerificationTimeoutMs } from "./windows-private-storage.js";
// The Windows handshake includes validating the discovery file's NTFS permissions and negotiating TLS.
export const localConnectTimeoutMs = process.platform === "win32" ? windowsStorageVerificationTimeoutMs + 10_000 : undefined;
export const listenLocalTransport = process.platform === "win32" ? listenWindowsLocalTransport : listenUnixSocket;
export async function connectLocalTransport(path, signal) {
    signal.throwIfAborted();
    const windows = process.platform === "win32";
    const socket = windows ? await connectWindowsLocalTransport(path, signal) : createConnection(path);
    // A socket can close without an error before connect or secureConnect.
    const closed = new AbortController();
    const abortOnClose = () => closed.abort(Object.assign(new Error("Protocol connection closed"), { code: "ECONNRESET" }));
    socket.once("close", abortOnClose);
    try {
        await once(socket, windows ? "secureConnect" : "connect", {
            signal: AbortSignal.any([signal, closed.signal]),
        });
        signal.throwIfAborted();
        return socket;
    }
    catch (error) {
        socket.destroy();
        signal.throwIfAborted();
        closed.signal.throwIfAborted();
        throw error;
    }
    finally {
        socket.off("close", abortOnClose);
    }
}
async function listenUnixSocket(path, onConnection) {
    await removeOwnedSocket(path);
    const server = createServer(onConnection);
    try {
        server.listen(path);
        await once(server, "listening");
        await chmod(path, 0o600);
    }
    catch (error) {
        server.close();
        throw error;
    }
    return async () => {
        await closeUnixSocket(server);
        await unlink(path).catch((error) => {
            if (!isNodeError(error) || error.code !== "ENOENT")
                throw error;
        });
    };
}
async function closeUnixSocket(server) {
    await new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
    });
}
async function removeOwnedSocket(path) {
    try {
        const metadata = await lstat(path);
        if (!metadata.isSocket())
            throw new Error(`Refusing to replace non-socket runtime path: ${path}`);
        await unlink(path);
    }
    catch (error) {
        if (!isNodeError(error) || error.code !== "ENOENT")
            throw error;
    }
}
function isNodeError(error) {
    return error instanceof Error && "code" in error;
}
//# sourceMappingURL=local-transport.js.map