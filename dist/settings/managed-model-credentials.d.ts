import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { type ProviderOption } from "./llm-settings.js";
export interface ModelsFile {
    providers: Record<string, unknown>;
}
export declare function apiKeyCredentialPath(root: string, provider: ProviderOption): string;
export declare function cookieCredentialPath(root: string, provider: ProviderOption): string;
export declare function headerCredentialPath(root: string, provider: ProviderOption, name: string): string;
export declare function credentialReference(path: string, platform?: NodeJS.Platform): string;
export declare function isManagedCredentialReference(value: unknown, path: string, platform?: NodeJS.Platform): boolean;
export declare function readModelsFile(path: string, allowPiSyntax?: boolean): Promise<ModelsFile>;
export declare function modelConfigRecord(value: unknown): Record<string, unknown> | undefined;
export declare function createPsporeModelRuntime(agentDir: string, credentialsDir: string, platform?: NodeJS.Platform): Promise<ModelRuntime>;
export declare function readManagedCredential(directory: string, path: string): Promise<string | undefined>;
//# sourceMappingURL=managed-model-credentials.d.ts.map