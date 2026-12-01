import { access, mkdir, mkdtemp, rm, unlink } from "node:fs/promises";
import { join } from "node:path";
import { parseConfig } from "../config/config.js";
import { atomicWriteFile, atomicWriteJson } from "../storage/atomic.js";
import { loadConfig } from "../storage/home.js";
import { discoverProviderModel, modelCatalogEndpoint } from "./llm-model-discovery.js";
import { validateModel } from "./llm-model-validation.js";
import { decodeLlmSettingsUpdate, isCustomHeaderName, PROVIDER_OPTIONS, RESERVED_HEADER_NAMES, } from "./llm-settings.js";
import { apiKeyCredentialPath, cookieCredentialPath, credentialReference, headerCredentialPath, isManagedCredentialReference, modelConfigRecord as record, readModelsFile, } from "./managed-model-credentials.js";
const DEFAULT_PROVIDER = "deepseek";
const DEFAULT_MODEL = "deepseek-v4-flash";
const SUPPORTED_APIS = new Set([
    "openai-completions",
    "openai-responses",
    "anthropic-messages",
    "google-generative-ai",
]);
export class LlmSettingsService {
    #home;
    #paths;
    #platform;
    #validator;
    constructor(home, paths, platform = process.platform, validator = validateModel) {
        this.#home = home;
        this.#paths = paths;
        this.#platform = platform;
        this.#validator = validator;
    }
    /**
     * Mirrors the daemon's own gate: without a persisted model it answers every prompt
     * with `model_not_configured`, so this is what "not configured yet" means to a client.
     */
    async isModelConfigured() {
        const config = await loadConfig(this.#home);
        return config.model !== null;
    }
    /**
     * `config.json` is authoritative for every field the settings panel edits.
     * `state/pi/models.json` is a derived catalog for the Pi runtime, so it is only
     * consulted to recover endpoint values written by a pre-0.1.15 build that had
     * nowhere else to store them.
     */
    async get() {
        const config = await loadConfig(this.#home);
        const provider = providerOption(config.model?.provider ?? DEFAULT_PROVIDER);
        const model = config.model?.model ?? DEFAULT_MODEL;
        const models = await this.#readModels();
        const providerConfig = record(models.providers[provider]);
        const legacyCustomModel = Array.isArray(providerConfig?.["models"])
            && providerConfig["models"].some((candidate) => record(candidate)?.["id"] === model);
        const baseUrl = config.model?.baseUrl
            ?? (typeof providerConfig?.["baseUrl"] === "string" ? providerConfig["baseUrl"] : "");
        const api = config.model?.api ?? modelApi(providerConfig?.["api"]);
        const apiKeyPath = config.model?.apiKeyFile ?? this.#credentialPath(provider);
        const cookiePath = config.model?.cookieFile ?? this.#cookiePath(provider);
        return {
            version: 1,
            provider,
            model,
            baseUrl,
            api,
            thinking: config.model?.thinking ?? "off",
            customModel: config.model?.customModel ?? legacyCustomModel,
            permissionMode: config.permissions.mode,
            autoCompactionEnabled: config.context.autoCompaction.enabled,
            autoCompactionTriggerTokens: config.context.autoCompaction.triggerTokens,
            autoCompactionReserveTokens: config.context.autoCompaction.reserveTokens,
            autoCompactionKeepRecentTokens: config.context.autoCompaction.keepRecentTokens,
            hasApiKey: await this.#hasApiKey(apiKeyPath, providerConfig),
            hasCookie: await this.#hasCookie(cookiePath, providerConfig),
            configPath: this.#paths.config,
            apiKeyPath,
            cookiePath,
            customHeaders: await this.#customHeaders(provider, providerConfig),
            modelsPath: this.#modelsPath(),
        };
    }
    /**
     * The header names live in the Pi catalog, which is what actually sends them;
     * the values live one file each, so what comes back says a value exists
     * without carrying it.
     */
    async #customHeaders(provider, providerConfig) {
        const headers = record(providerConfig?.["headers"]) ?? {};
        const settings = [];
        for (const name of Object.keys(headers)) {
            if (!isCustomHeaderName(name) || RESERVED_HEADER_NAMES.includes(name.toLowerCase()))
                continue;
            const path = this.#headerPath(provider, name);
            settings.push({ name, hasValue: await exists(path), path });
        }
        return settings;
    }
    #headerPath(provider, name) {
        return headerCredentialPath(this.#paths.credentials, provider, name);
    }
    async save(update) {
        update = decodeLlmSettingsUpdate(update);
        const currentConfig = await loadConfig(this.#home);
        const models = await this.#readModels();
        const providerConfig = { ...(record(models.providers[update.provider]) ?? {}) };
        const previousBaseUrl = typeof providerConfig["baseUrl"] === "string" ? providerConfig["baseUrl"] : undefined;
        const previousModel = currentConfig.model;
        const sameCompatibleSelection = update.provider === "custom-openai" && previousModel?.provider === update.provider &&
            previousModel.model === update.model && previousModel.customModel === false && previousBaseUrl === update.baseUrl &&
            providerConfig["api"] === update.api;
        const endpoint = modelCatalogEndpoint(update);
        const credentialPath = this.#credentialPath(update.provider);
        const cookiePath = this.#cookiePath(update.provider);
        const credentialExists = await exists(credentialPath);
        const cookieExists = await exists(cookiePath);
        if (update.baseUrl)
            providerConfig["baseUrl"] = update.baseUrl;
        else
            delete providerConfig["baseUrl"];
        if (update.customModel) {
            providerConfig["api"] = update.api;
            providerConfig["models"] = upsertCustomModel(providerConfig["models"], update.model);
        }
        else {
            if (update.api === "provider-default")
                delete providerConfig["api"];
            else
                providerConfig["api"] = update.api;
            if (Array.isArray(providerConfig["models"])) {
                const remainingModels = providerConfig["models"].filter(candidate => {
                    const definition = record(candidate);
                    return definition?.["id"] !== update.model ||
                        (update.provider === "custom-openai" ? sameCompatibleSelection :
                            definition["baseUrl"] === endpoint.baseUrl && definition["api"] === endpoint.api);
                });
                if (remainingModels.length > 0)
                    providerConfig["models"] = remainingModels;
                else
                    delete providerConfig["models"];
            }
        }
        if (update.apiKey || (credentialExists && !update.clearApiKey)) {
            providerConfig["apiKey"] = credentialReference(credentialPath, this.#platform);
        }
        else if (update.clearApiKey && isManagedCredentialReference(providerConfig["apiKey"], credentialPath, this.#platform)) {
            delete providerConfig["apiKey"];
        }
        const headers = { ...(record(providerConfig["headers"]) ?? {}) };
        if (update.cookie || (cookieExists && !update.clearCookie)) {
            headers["Cookie"] = credentialReference(cookiePath, this.#platform);
        }
        else {
            delete headers["Cookie"];
        }
        // A client that predates custom headers omits the field and keeps whatever
        // is stored; one that sends it is describing the complete set.
        const headerWrites = [];
        const headerRemovals = [];
        if (update.customHeaders) {
            const kept = new Set(update.customHeaders.map((header) => header.name.toLowerCase()));
            for (const name of Object.keys(headers)) {
                if (RESERVED_HEADER_NAMES.includes(name.toLowerCase()))
                    continue;
                if (kept.has(name.toLowerCase()))
                    continue;
                if (isCustomHeaderName(name))
                    headerRemovals.push(this.#headerPath(update.provider, name));
                delete headers[name];
            }
            for (const header of update.customHeaders) {
                const path = this.#headerPath(update.provider, header.name);
                if (header.value === undefined && !(await exists(path))) {
                    throw new Error(`Header ${header.name} has no stored value; send one with it.`);
                }
                if (header.value !== undefined)
                    headerWrites.push({ path, value: header.value });
                // Re-keying by the name as typed keeps a rename from leaving both behind.
                for (const existing of Object.keys(headers)) {
                    if (existing !== header.name && existing.toLowerCase() === header.name.toLowerCase())
                        delete headers[existing];
                }
                headers[header.name] = credentialReference(path, this.#platform);
            }
        }
        else if (this.#platform === "win32") {
            for (const name of Object.keys(headers)) {
                if (!isCustomHeaderName(name) || RESERVED_HEADER_NAMES.includes(name.toLowerCase()))
                    continue;
                const path = this.#headerPath(update.provider, name);
                if (isManagedCredentialReference(headers[name], path, this.#platform)) {
                    headers[name] = credentialReference(path, this.#platform);
                }
            }
        }
        if (Object.keys(headers).length > 0)
            providerConfig["headers"] = headers;
        else
            delete providerConfig["headers"];
        const nextModels = { ...models, providers: { ...models.providers } };
        if (Object.keys(providerConfig).length > 0)
            nextModels.providers[update.provider] = providerConfig;
        else
            delete nextModels.providers[update.provider];
        const nextConfig = parseConfig({
            ...currentConfig,
            model: {
                provider: update.provider,
                model: update.model,
                thinking: update.thinking,
                ...(update.baseUrl ? { baseUrl: update.baseUrl } : {}),
                api: update.api,
                customModel: update.customModel,
                // Record where the secrets live, never the secrets themselves.
                apiKeyFile: credentialPath,
                cookieFile: cookiePath,
            },
            permissions: { ...currentConfig.permissions, mode: update.permissionMode },
            context: {
                ...currentConfig.context,
                autoCompaction: {
                    enabled: update.autoCompactionEnabled ?? currentConfig.context.autoCompaction.enabled,
                    triggerTokens: update.autoCompactionTriggerTokens ?? currentConfig.context.autoCompaction.triggerTokens,
                    reserveTokens: update.autoCompactionReserveTokens ?? currentConfig.context.autoCompaction.reserveTokens,
                    keepRecentTokens: update.autoCompactionKeepRecentTokens ?? currentConfig.context.autoCompaction.keepRecentTokens,
                },
            },
        }, this.#home);
        if (!(await this.#validateModel(nextModels, update.provider, update.model))) {
            if (update.customModel)
                throw new Error(`Could not register ${update.provider}/${update.model}`);
            const stagedCredentials = new Map(headerWrites.map(({ path, value }) => [path, value]));
            if (update.apiKey)
                stagedCredentials.set(credentialPath, update.apiKey);
            if (update.cookie)
                stagedCredentials.set(cookiePath, update.cookie);
            const discovered = await discoverProviderModel({
                provider: update.provider,
                model: update.model,
                endpoint,
                previousBaseUrl,
                providerConfig,
                credentialsDir: this.#paths.credentials,
                platform: this.#platform,
                stagedCredentials,
            });
            providerConfig["models"] = [...(Array.isArray(providerConfig["models"]) ? providerConfig["models"] : []), discovered];
            nextModels.providers[update.provider] = providerConfig;
            if (!(await this.#validateModel(nextModels, update.provider, update.model))) {
                throw new Error(`Could not register ${update.provider}/${update.model}`);
            }
        }
        if (update.apiKey || update.cookie || headerWrites.length > 0) {
            await mkdir(this.#paths.credentials, { recursive: true, mode: 0o700 });
        }
        for (const write of headerWrites)
            await atomicWriteFile(write.path, write.value, 0o600);
        if (update.apiKey) {
            await atomicWriteFile(credentialPath, update.apiKey, 0o600);
        }
        if (update.cookie) {
            await atomicWriteFile(cookiePath, update.cookie, 0o600);
        }
        await atomicWriteJson(this.#modelsPath(), nextModels, 0o600);
        await atomicWriteJson(this.#paths.config, nextConfig, 0o600);
        if (update.clearApiKey)
            await unlink(credentialPath).catch(ignoreMissingFile);
        if (update.clearCookie)
            await unlink(cookiePath).catch(ignoreMissingFile);
        for (const path of headerRemovals)
            await unlink(path).catch(ignoreMissingFile);
        return this.get();
    }
    #readModels() {
        return readModelsFile(this.#modelsPath());
    }
    async #validateModel(models, provider, model) {
        const temporaryDirectory = await mkdtemp(join(this.#paths.agentDir, ".settings-validate-"));
        try {
            const modelsPath = join(temporaryDirectory, "models.json");
            const authPath = join(temporaryDirectory, "auth.json");
            await atomicWriteJson(modelsPath, models, 0o600);
            await atomicWriteJson(authPath, {}, 0o600);
            return await this.#validator({ authPath, modelsPath, provider, model });
        }
        finally {
            await rm(temporaryDirectory, { recursive: true, force: true });
        }
    }
    async #hasApiKey(path, providerConfig) {
        if (await exists(path))
            return true;
        const value = providerConfig?.["apiKey"];
        return typeof value === "string" && value.length > 0 && !isManagedCredentialReference(value, path, this.#platform);
    }
    async #hasCookie(path, providerConfig) {
        if (await exists(path))
            return true;
        const headers = record(providerConfig?.["headers"]);
        const value = headers?.["Cookie"];
        return typeof value === "string" && value.length > 0 && !isManagedCredentialReference(value, path, this.#platform);
    }
    #credentialPath(provider) {
        return apiKeyCredentialPath(this.#paths.credentials, provider);
    }
    #cookiePath(provider) {
        return cookieCredentialPath(this.#paths.credentials, provider);
    }
    #modelsPath() {
        return join(this.#paths.agentDir, "models.json");
    }
}
function upsertCustomModel(value, model) {
    const models = Array.isArray(value) ? [...value] : [];
    const index = models.findIndex((candidate) => record(candidate)?.["id"] === model);
    const current = index >= 0 ? (record(models[index]) ?? {}) : {};
    const next = { ...current, id: model, name: typeof current["name"] === "string" ? current["name"] : model };
    if (index >= 0)
        models[index] = next;
    else
        models.push(next);
    return models;
}
function modelApi(value) {
    return typeof value === "string" && SUPPORTED_APIS.has(value) ? value : "provider-default";
}
function providerOption(value) {
    if (PROVIDER_OPTIONS.includes(value))
        return value;
    throw new Error(`Unsupported provider ${value}; choose deepseek, openai, or custom-openai`);
}
async function exists(path) {
    try {
        await access(path);
        return true;
    }
    catch (error) {
        if (isNodeError(error) && error.code === "ENOENT")
            return false;
        throw error;
    }
}
function ignoreMissingFile(error) {
    if (!isNodeError(error) || error.code !== "ENOENT")
        throw error;
}
function isNodeError(error) {
    return error instanceof Error && "code" in error;
}
//# sourceMappingURL=llm-settings-service.js.map