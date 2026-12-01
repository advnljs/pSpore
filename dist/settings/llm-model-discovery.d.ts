import { type LlmSettingsUpdate } from "./llm-settings.js";
interface ModelCatalogEndpoint {
    baseUrl: string;
    api: "openai-responses" | "openai-completions";
    apiKeyEnv?: "OPENAI_API_KEY" | "DEEPSEEK_API_KEY";
}
export declare function modelCatalogEndpoint(update: LlmSettingsUpdate): ModelCatalogEndpoint;
export declare function discoverProviderModel(options: {
    provider: LlmSettingsUpdate["provider"];
    model: string;
    endpoint: ModelCatalogEndpoint;
    previousBaseUrl: string | undefined;
    providerConfig: Record<string, unknown>;
    credentialsDir: string;
    platform: NodeJS.Platform;
    stagedCredentials: ReadonlyMap<string, string>;
}): Promise<Record<string, unknown>>;
export {};
//# sourceMappingURL=llm-model-discovery.d.ts.map