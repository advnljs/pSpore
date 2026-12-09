import { type ToolDefinition } from "../pi/define-tool.js";
import type { SessionWorkingMemory } from "../sessions/working-memory.js";
import { type MemoryService } from "./memory-service.js";
import { type UserFactSource } from "./user-fact-source.js";
export declare function createMemoryTools(sessionId: string, memory: MemoryService, recordingSession?: () => UserFactSource | undefined, workingMemory?: SessionWorkingMemory): readonly ToolDefinition[];
//# sourceMappingURL=memory-tools.d.ts.map