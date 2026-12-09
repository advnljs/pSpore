import type { ResolvedEditPath } from "../platform/edit-path.js";
import { GLOBAL_MEMORY_FILE, USER_MEMORY_FILE } from "./memory-paths.js";
export declare const PROFILE_EDIT_GUIDANCE: string;
export declare function isMemoryEditTarget(workspaceRoot: string, file: typeof USER_MEMORY_FILE | typeof GLOBAL_MEMORY_FILE, path: string, { target, readTarget }: ResolvedEditPath): Promise<boolean>;
export declare function namesUserProfile(workspaceRoot: string, path: string, requestedPath: string, userInput: string | undefined): boolean;
//# sourceMappingURL=profile-edit.d.ts.map