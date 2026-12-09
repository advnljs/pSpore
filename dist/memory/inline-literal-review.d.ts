import type { PsporePaths } from "../storage/home.js";
export type InlineLiteralPreview = {
    callId: string;
    source: string;
    text: string;
    check(): Promise<void>;
    discard(): void;
};
export type InlineLiteralReviewAccess = {
    canRead(): Promise<boolean>;
    generation(provider: string): Promise<string>;
    offer(preview: InlineLiteralPreview): void;
};
export declare function modelConfigurationIdentity(paths: PsporePaths, provider: string): Promise<string>;
//# sourceMappingURL=inline-literal-review.d.ts.map