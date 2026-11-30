import { type TLSSocket } from "node:tls";
export declare function listenWindowsLocalTransport(path: string, onConnection: (socket: TLSSocket) => void): Promise<() => Promise<void>>;
export declare function connectWindowsLocalTransport(path: string, signal?: AbortSignal): Promise<TLSSocket>;
//# sourceMappingURL=windows-local-transport.d.ts.map