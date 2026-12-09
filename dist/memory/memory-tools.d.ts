import { type ToolDefinition } from "../pi/define-tool.js";
import type { SessionWorkingMemory } from "../sessions/working-memory.js";
import { type MemoryService } from "./memory-service.js";
export declare function createMemoryTools(sessionId: string, memory: MemoryService, recordingSession?: () => string | undefined, workingMemory?: SessionWorkingMemory): readonly ToolDefinition[];
//# sourceMappingURL=memory-tools.d.ts.map