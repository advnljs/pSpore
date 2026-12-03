import { Type } from "typebox";
export declare function createWindowsProcessDetails(currentUserInput?: () => string | undefined): import("../pi/define-tool.js").ToolDefinition<Type.TObject<{
    scope: Type.TOptional<Type.TUnion<[Type.TLiteral<"standard">, Type.TLiteral<"administrator">]>>;
}>, import("../shell/windows-process-diagnostics.js").WindowsProcessDiagnosticsResult, any> & import("../pi/define-tool.js").ToolDefinition<any, any, any>;
//# sourceMappingURL=windows-process-details.d.ts.map