export declare const windowsStorageVerificationTimeoutMs = 90000;
export declare function prepareWindowsPrivateHome(home: string): Promise<void>;
export declare function assertWindowsPrivateDirectory(path: string, signal?: AbortSignal): Promise<void>;
export declare function assertWindowsPrivateFile(path: string, signal?: AbortSignal): Promise<void>;
export declare function assertWindowsPrivateFileDestination(path: string): Promise<void>;
//# sourceMappingURL=windows-private-storage.d.ts.map