/** Path of the indexing binary shipped inside a bundled skill directory. */
export declare function bundledIndexerPath(skillPath: string): string;
/** A mounted directory or an unexecutable placeholder is not an installed helper. */
export declare function indexerExecutableAvailable(binaryPath: string): Promise<boolean>;
//# sourceMappingURL=indexer-capability.d.ts.map