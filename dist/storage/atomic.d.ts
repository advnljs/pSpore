export declare function atomicWriteFile(path: string, content: string | Uint8Array, mode?: number, beforeRename?: () => Promise<void>): Promise<void>;
export declare function syncDirectory(directory: string): Promise<void>;
export declare function atomicWriteJson(path: string, value: unknown, mode?: number): Promise<void>;
export declare function appendJsonLine(path: string, value: unknown, mode?: number): Promise<void>;
//# sourceMappingURL=atomic.d.ts.map