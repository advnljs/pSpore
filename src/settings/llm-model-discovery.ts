import { isCustomHeaderName, type LlmSettingsUpdate } from "./llm-settings.js";
import {
  apiKeyCredentialPath,
  cookieCredentialPath,
  headerCredentialPath,
  isManagedCredentialReference,
  modelConfigRecord as record,
  readManagedCredential,
} from "./managed-model-credentials.js";

const MODEL_LIST_TIMEOUT_MS = 8_000;
const MAX_MODEL_LIST_BYTES = 4_194_304;

interface ModelCatalogEndpoint {
  baseUrl: string;
  api: "openai-responses" | "openai-completions";
  apiKeyEnv?: "OPENAI_API_KEY" | "DEEPSEEK_API_KEY";
}

export function modelCatalogEndpoint(update: LlmSettingsUpdate): ModelCatalogEndpoint {
  if (update.provider === "openai") {
    return { baseUrl: "https://api.openai.com/v1", api: "openai-responses", apiKeyEnv: "OPENAI_API_KEY" };
  }
  if (update.provider === "deepseek") {
    return { baseUrl: "https://api.deepseek.com", api: "openai-completions", apiKeyEnv: "DEEPSEEK_API_KEY" };
  }
  if (update.api !== "openai-completions" && update.api !== "openai-responses") {
    throw new Error("Select an OpenAI-compatible API to check the provider model list");
  }
  return { baseUrl: update.baseUrl, api: update.api };
}

export async function discoverProviderModel(options: {
  provider: LlmSettingsUpdate["provider"];
  model: string;
  endpoint: ModelCatalogEndpoint;
  previousBaseUrl: string | undefined;
  providerConfig: Record<string, unknown>;
  credentialsDir: string;
  platform: NodeJS.Platform;
  stagedCredentials: ReadonlyMap<string, string>;
}): Promise<Record<string, unknown>> {
  const { provider, model, endpoint, previousBaseUrl, providerConfig, credentialsDir, platform, stagedCredentials } = options;
  const label = `Could not verify ${provider}/${model} in the provider model list`;
  if (process.env["PI_OFFLINE"] !== undefined) throw new Error(`${label}: offline mode is enabled`);

  const url = new URL(endpoint.baseUrl);
  // The preset credentials belong to their fixed API origins. For a compatible
  // endpoint, persisted credentials can only be reused on the previous origin.
  const mayReuseCredentials = provider !== "custom-openai" ||
    (previousBaseUrl !== undefined && new URL(previousBaseUrl).origin === url.origin);
  const credential = async (reference: unknown, path: string): Promise<string | undefined> => {
    const staged = stagedCredentials.get(path);
    if (staged !== undefined) return staged;
    if (typeof reference !== "string") return undefined;
    if (!mayReuseCredentials) {
      throw new Error(`${label}: replace or clear the stored credentials before checking a different origin`);
    }
    if (isManagedCredentialReference(reference, path, platform)) return readManagedCredential(credentialsDir, path);
    // Pi accepts command and template expressions in hand-edited catalogs.
    // Model discovery must not execute them or export their environment values.
    if (reference.startsWith("!") || reference.includes("$")) {
      throw new Error(`${label}: enter the provider credentials in pSpore settings`);
    }
    return reference;
  };

  const keyReference = providerConfig["apiKey"];
  const apiKey = (await credential(keyReference, apiKeyCredentialPath(credentialsDir, provider))) ??
    (keyReference === undefined && endpoint.apiKeyEnv ? process.env[endpoint.apiKeyEnv]?.trim() : undefined);
  const values = new Map<string, string>();
  if (apiKey) values.set("authorization", `Bearer ${apiKey}`);
  if (provider === "openai") {
    // Match the headers that the OpenAI SDK sends by default for the project.
    const organization = process.env["OPENAI_ORG_ID"];
    const project = process.env["OPENAI_PROJECT_ID"];
    if (organization) values.set("openai-organization", organization);
    if (project) values.set("openai-project", project);
  }
  for (const [name, reference] of Object.entries(record(providerConfig["headers"]) ?? {})) {
    if (!isCustomHeaderName(name)) continue;
    const lower = name.toLowerCase();
    const path = lower === "cookie" ? cookieCredentialPath(credentialsDir, provider) : headerCredentialPath(credentialsDir, provider, name);
    const value = await credential(reference, path);
    if (value !== undefined) values.set(lower, value);
  }
  if (apiKey && providerConfig["authHeader"] === true) values.set("authorization", `Bearer ${apiKey}`);
  if (endpoint.apiKeyEnv && !values.has("authorization")) throw new Error(`${label}: configure a provider API key first`);

  url.pathname = `${url.pathname.replace(/\/+$/, "")}/models`;
  const signal = AbortSignal.timeout(MODEL_LIST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(url, { headers: Object.fromEntries(values), signal, redirect: "manual" });
  } catch {
    throw new Error(`${label}: ${signal.aborted ? "the request timed out" : "the service could not be reached"}`);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    if (response.status >= 300 && response.status < 400) throw new Error(`${label}: the service redirected the request`);
    throw new Error(`${label}: the service returned HTTP ${response.status}`);
  }
  let list: unknown;
  try {
    list = await readModelList(response);
  } catch {
    throw new Error(`${label}: ${signal.aborted ? "the request timed out" : "the service returned an invalid model list"}`);
  }
  const entries = record(list)?.["data"];
  if (!Array.isArray(entries)) throw new Error(`${label}: the service returned an invalid model list`);
  if (!entries.some(candidate => record(candidate)?.["id"] === model)) {
    throw new Error(`The provider model list does not contain ${provider}/${model}`);
  }

  // A compatible model inherits the provider endpoint, like a manual entry.
  // Preset entries record the API and base URL explicitly for the Pi runtime.
  return provider === "custom-openai"
    ? { id: model, name: model }
    : { id: model, name: model, baseUrl: endpoint.baseUrl, api: endpoint.api };
}

async function readModelList(response: Response): Promise<unknown> {
  if (!response.body) throw new Error("Empty model list");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let length = 0;
  let json = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_MODEL_LIST_BYTES) throw new Error("Model list is too large");
      json += decoder.decode(value, { stream: true });
    }
    return JSON.parse(json + decoder.decode());
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
