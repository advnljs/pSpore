export type { ToolDefinition } from "@earendil-works/pi-coding-agent";

// Pi's helper only preserves the inferred tool parameter type. Keep that type
// so tool metadata can be assembled without loading the SDK runtime.
export const defineTool = (<T>(tool: T): T => tool) as typeof import("@earendil-works/pi-coding-agent").defineTool;
