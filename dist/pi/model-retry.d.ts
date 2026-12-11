import type { AgentSession } from "@earendil-works/pi-coding-agent";
type StreamModel = AgentSession["agent"]["streamFunction"];
interface RetryEvents {
    scheduled(attempt: number, maxAttempts: number, delayMs: number): void;
    completed(attempt: number, outcome: "succeeded" | "exhausted" | "aborted" | "overflow"): void;
}
export declare function retryModelRequests(stream: StreamModel, events: RetryEvents): StreamModel;
export declare function modelRetryFailure(attempts: number): string;
export {};
//# sourceMappingURL=model-retry.d.ts.map