import type { SystemServiceLaunchSpec } from "./system-service.js";
export interface ServiceRuntimeIdentity {
    execPath: string;
    argvEntry?: string;
    moduleUrl: string;
    electron?: boolean;
    resourcesPath?: string;
}
/** Build a stable service command for npm, source builds, SEA, or Electron packages. */
export declare function serviceLaunchSpec(home: string, workspace: string, identity: ServiceRuntimeIdentity): Promise<SystemServiceLaunchSpec>;
/** Only the console runtime inside our portable layout may dispatch to its sibling GUI. */
export declare function portableWindowsDesktop(moduleUrl: string, execPath: string): string | undefined;
//# sourceMappingURL=service-launch.d.ts.map