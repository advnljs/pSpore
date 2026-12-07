import { type ToolDefinition } from "../pi/define-tool.js";
import type { PinnedContextLoader } from "../memory/context-loader.js";
import type { SearchService } from "../memory/search-service.js";
import { type ShellService } from "../shell/shell-service.js";
export interface CoreToolOptions {
    workspaceRoot: string;
    sessionsRoot?: string;
    pinnedContext?: Pick<PinnedContextLoader, "validateMemoryUpdate">;
    shell: ShellService;
    defaultShellTimeoutMs: number;
    maxShellOutputBytes: number;
    maxReadBytes?: number;
    /** Largest document `document` will open; defaults to `DEFAULT_MAX_DOCUMENT_BYTES`. */
    maxDocumentBytes?: number;
    maxSearchOutputBytes?: number;
    retrieval?: Pick<SearchService, "search">;
    defaultSearchMaxResults?: number;
    defaultSearchMaxReturnedTokens?: number;
}
export declare function coreToolSystemPrompt(platform?: NodeJS.Platform): string;
export declare function createCoreTools(options: CoreToolOptions): readonly ToolDefinition[];
export declare function validateCoreToolCall(toolName: string, input: Readonly<Record<string, unknown>>, currentUserInput: string | undefined): string | undefined;
export declare function createCoreShellTool(options: Pick<CoreToolOptions, "workspaceRoot" | "shell" | "defaultShellTimeoutMs" | "maxShellOutputBytes">, currentUserInput?: () => string | undefined, platform?: NodeJS.Platform): ToolDefinition;
//# sourceMappingURL=core-tools.d.ts.map