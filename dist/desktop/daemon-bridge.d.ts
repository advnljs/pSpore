import type { EventEnvelope, ServerHelloFrame } from "../protocol/schema.js";
import { type DesktopBootstrap, type DesktopFrame, type DesktopVersions } from "./ipc-contract.js";
interface ProtocolClientLike {
    connect(): Promise<ServerHelloFrame>;
    close(): Promise<void>;
    command<T = unknown>(type: string, payload: unknown, options?: {
        id?: string;
        sessionId?: string;
        expectedRevision?: number;
    }): Promise<T>;
    subscribe(listener: (event: EventEnvelope) => void): () => void;
    subscribeConnection(listener: (connected: boolean, error?: Error) => void): () => void;
}
export interface DaemonBridgeOptions {
    socketPath: string;
    stagingRoot: string;
    versions: DesktopVersions;
    clientId?: string;
    platform?: NodeJS.Platform;
    startAgent?: () => Promise<void>;
    reconnectDelay?: (attempt: number) => number;
    clientFactory?: (cursors: Record<string, number>) => ProtocolClientLike;
}
export declare class DaemonBridge {
    #private;
    constructor(options: DaemonBridgeOptions);
    start(): void;
    stop(): Promise<void>;
    bootstrap(): DesktopBootstrap;
    /** Keep the reconnect loop active even if restarting the daemon fails. */
    restartAndReconnect(restart: () => Promise<void>): Promise<void>;
    startAgent(): Promise<void>;
    get canRestartToApplySettings(): boolean;
    get upgradingAgent(): boolean;
    upgradeAgent(instanceId: string, restart: () => Promise<void>): Promise<void>;
    subscribe(listener: (frame: DesktopFrame) => void): () => void;
    dispatch(value: unknown): Promise<unknown>;
}
export {};
//# sourceMappingURL=daemon-bridge.d.ts.map