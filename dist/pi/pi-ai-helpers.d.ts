import type { AssistantMessage, ImageContent, TextContent, ThinkingContent, ToolCall } from "@earendil-works/pi-ai";
type Content = TextContent | ImageContent | ThinkingContent | ToolCall;
/** Extract and join text from message content, as pi-ai's `contentText` does. */
export declare function contentText(content: string | readonly Content[], separator?: string): string;
/** pi-ai 0.84.1 `OVERFLOW_PATTERNS`: provider errors that mean the input exceeded the context window. */
export declare const CONTEXT_OVERFLOW_PATTERNS: readonly RegExp[];
/**
 * Whether a failed assistant message reports a context overflow. This is
 * pi-ai's `isContextOverflow` for `stopReason: "error"`, the only case pSpore
 * checks; silent and length-stop overflows are left to Pi's own compaction.
 */
export declare function isContextOverflowError(message: AssistantMessage): boolean;
export {};
//# sourceMappingURL=pi-ai-helpers.d.ts.map