/** Use the Windows kernel to release the guard when its owning process exits. */
export declare function acquireWindowsRuntimeGuard(path: string, deadline?: number): Promise<() => Promise<void>>;
//# sourceMappingURL=windows-runtime-guard.d.ts.map