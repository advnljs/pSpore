import { type Socket } from "node:net";
import { listenWindowsLocalTransport } from "./windows-local-transport.js";
export declare const localConnectTimeoutMs: number | undefined;
export declare const listenLocalTransport: typeof listenWindowsLocalTransport | typeof listenUnixSocket;
export declare function connectLocalTransport(path: string, signal: AbortSignal): Promise<Socket>;
declare function listenUnixSocket(path: string, onConnection: (socket: Socket) => void): Promise<() => Promise<void>>;
export {};
//# sourceMappingURL=local-transport.d.ts.map