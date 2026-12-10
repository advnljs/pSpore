/** Only spans one live, directly received user request. */
export declare class ReadStall {
    #private;
    observe(tool: string, input: unknown, result: {
        content: readonly unknown[];
        details?: unknown;
    }): void;
    completedCompaction(): void;
    offerRecovery(): boolean;
    shouldStop(): boolean;
}
//# sourceMappingURL=read-stall.d.ts.map