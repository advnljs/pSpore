interface ShellHostPolicy {
    readonly generalDenyCapability?: "process.exec";
    readonly syntaxRiskReasons: (normalizedCommand: string) => string[];
}
export declare function shellHostPolicy(platform: NodeJS.Platform): ShellHostPolicy;
export {};
//# sourceMappingURL=host-policy.d.ts.map