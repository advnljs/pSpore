import type { InterruptedRequest } from "../domain/runtime.js";
import type { SessionWorkingMemory } from "./working-memory.js";
export type InterruptedBranch = {
    anchors: ReadonlySet<string | null>;
    consumed: ReadonlySet<string>;
};
export declare class InterruptedRequests {
    #private;
    private constructor();
    static open(storage: SessionWorkingMemory, sessionId: string, upstream: string, branch: () => InterruptedBranch, onError: (error: unknown) => void): Promise<InterruptedRequests>;
    get count(): number;
    get mayHaveRecovered(): boolean;
    recovered(allowPreview: boolean): Promise<InterruptedRequest[]>;
    admit(mode: InterruptedRequest["mode"], receivedAt: string, text: string, anchor: string | null): Promise<string>;
    consume(id: string): void;
    withdraw(id: string, recoveredOnly?: boolean): Promise<boolean>;
}
//# sourceMappingURL=interrupted-requests.d.ts.map