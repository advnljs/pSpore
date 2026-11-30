import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { lstat, readFile, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { connect, createServer } from "node:tls";
import { atomicWriteJson } from "../storage/atomic.js";
import { assertWindowsPrivateDirectory, assertWindowsPrivateFile } from "./windows-private-storage.js";
const WINDOWS_LOCAL_HOST = "127.0.0.1";
const HANDSHAKE_TIMEOUT_MS = 5_000;
const PSK_IDENTITY = "pSpore local daemon v1";
// Only the PSK cipher is enabled. A TLS peer using a certificate cannot
// substitute for the daemon, even though certificate validation is disabled.
const tlsOptions = {
    minVersion: "TLSv1.2",
    maxVersion: "TLSv1.2",
    ciphers: "ECDHE-PSK-CHACHA20-POLY1305",
};
export async function listenWindowsLocalTransport(path, onConnection) {
    if (process.platform === "win32") {
        await assertWindowsPrivateDirectory(dirname(path));
        await ignoreMissing(() => assertWindowsPrivateFile(path));
    }
    const key = randomBytes(32);
    const rawConnections = new Set();
    const server = createServer({
        ...tlsOptions,
        handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
        pskCallback: (_socket, identity) => identity === PSK_IDENTITY ? key : null,
    }, onConnection);
    server.on("connection", (connection) => {
        rawConnections.add(connection);
        connection.once("close", () => rawConnections.delete(connection));
    });
    server.listen({ host: WINDOWS_LOCAL_HOST, port: 0, exclusive: true });
    await once(server, "listening");
    const closeServer = async () => {
        for (const connection of rawConnections)
            connection.destroy();
        await new Promise((resolve, reject) => {
            server.close((error) => error ? reject(error) : resolve());
        });
    };
    try {
        const address = server.address();
        if (!address || typeof address === "string")
            throw new Error("Local daemon has no loopback address");
        // The private DACL protects both the port and the freshly generated
        // per-instance key from the other accounts that can reach loopback.
        const discovery = { version: 1, port: address.port, key: key.toString("base64") };
        await atomicWriteJson(path, discovery);
        const stop = async () => {
            try {
                await ignoreMissing(async () => {
                    const current = await readDiscovery(path);
                    if (current.key === discovery.key)
                        await unlink(path);
                });
            }
            finally {
                await closeServer();
            }
        };
        let stopped;
        return () => stopped ??= stop();
    }
    catch (error) {
        await closeServer();
        throw error;
    }
}
export async function connectWindowsLocalTransport(path, signal) {
    const discovery = await readDiscovery(path, signal);
    signal?.throwIfAborted();
    const key = Buffer.from(discovery.key, "base64");
    return connect({
        ...tlsOptions,
        host: WINDOWS_LOCAL_HOST,
        port: discovery.port,
        rejectUnauthorized: false,
        pskCallback: () => ({ identity: PSK_IDENTITY, psk: key }),
    });
}
async function readDiscovery(path, signal) {
    if (process.platform === "win32")
        await assertWindowsPrivateFile(path, signal);
    const metadata = await lstat(path);
    if (!metadata.isFile() || metadata.size > 1_024)
        throw new Error(`Invalid local daemon discovery file: ${path}`);
    const value = JSON.parse(await readFile(path, { encoding: "utf8", signal }));
    if (!value || typeof value !== "object"
        || Reflect.get(value, "version") !== 1
        || !validPort(Reflect.get(value, "port"))
        || !validKey(Reflect.get(value, "key"))) {
        throw new Error(`Invalid local daemon discovery file: ${path}`);
    }
    return value;
}
function validPort(value) {
    return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 65_535;
}
function validKey(value) {
    return typeof value === "string" && /^[A-Za-z0-9+/]{43}=$/.test(value);
}
async function ignoreMissing(operation) {
    try {
        await operation();
    }
    catch (error) {
        if (!(error instanceof Error) || Reflect.get(error, "code") !== "ENOENT")
            throw error;
    }
}
//# sourceMappingURL=windows-local-transport.js.map