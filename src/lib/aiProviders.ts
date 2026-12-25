import { v4 as uuidv4 } from "uuid";
import { requestAi } from "@/lib/aiTransport";
import { useSettingsStore } from "@/stores/settingsStore";

export type AiProviderType = "openai" | "anthropic" | "openrouter" | "custom";
export type AiCompatibility = "openai" | "anthropic";

/** A provider the user added in Settings. */
export interface AiProvider {
  id: string;
  type: AiProviderType;
  name: string;
  apiKey: string;
  /** Only used by custom providers */
  baseUrl: string;
  compatibility: AiCompatibility;
}

export const AI_PROVIDER_TYPES: Record<
  AiProviderType,
  { label: string; keyPlaceholder: string; keyUrl?: string }
> = {
  openai: {
    label: "OpenAI",
    keyPlaceholder: "sk-...",
    keyUrl: "https://platform.openai.com/api-keys",
  },
  anthropic: {
    label: "Anthropic",
    keyPlaceholder: "sk-ant-...",
    keyUrl: "https://platform.claude.com/settings/keys",
  },
  openrouter: {
    label: "OpenRouter",
    keyPlaceholder: "sk-or-v1-...",
    keyUrl: "https://openrouter.ai/keys",
  },
  custom: {
    label: "Custom",
    keyPlaceholder: "Leave empty if the server needs none",
  },
};

type GetSetting = (key: string, defaultValue?: string) => string;

// ─── Saved configuration ────────────────────────────────────────────
// Kept in `settings`, the one table that never syncs, because it holds keys.

const PROVIDERS_KEY = "ai_providers";
const ACTIVE_KEY = "ai_active_models";
const DEFAULT_KEY = "ai_model";

export interface AiConfig {
  providers: AiProvider[];
  /** References of the models offered in the pickers */
  activeModels: string[];
  /** One of the active models, or null when there are none */
  defaultModel: string | null;
}

export function getAiConfig(getSetting: GetSetting): AiConfig {
  let providers: AiProvider[] = [];
  try {
    providers = JSON.parse(getSetting(PROVIDERS_KEY, "") || "[]");
  } catch {
    // unreadable: treat as none
  }
  const ids = new Set(providers.map((p) => p.id));
  const activeModels = getSetting(ACTIVE_KEY, "")
    .split(",")
    .filter((ref) => ids.has(parseModelRef(ref).providerId));
  const saved = getSetting(DEFAULT_KEY, "");
  const defaultModel = activeModels.includes(saved) ? saved : (activeModels[0] ?? null);
  return { providers, activeModels, defaultModel };
}

function currentConfig(): AiConfig {
  return getAiConfig(useSettingsStore.getState().getSetting);
}

async function saveModels(activeModels: string[], defaultModel: string | null) {
  const { setSetting } = useSettingsStore.getState();
  await setSetting(ACTIVE_KEY, activeModels.join(","));
  await setSetting(DEFAULT_KEY, defaultModel ?? "");
}

function saveProviders(providers: AiProvider[]) {
  return useSettingsStore.getState().setSetting(PROVIDERS_KEY, JSON.stringify(providers));
}

/** Add a provider, or update the one with the same id. */
export async function saveProvider(data: Omit<AiProvider, "id"> & { id?: string }): Promise<void> {
  const { providers } = currentConfig();
  const provider: AiProvider = { ...data, id: data.id ?? uuidv4() };
  localStorage.removeItem(cacheKey(provider.id));
  await saveProviders(
    providers.some((p) => p.id === provider.id)
      ? providers.map((p) => (p.id === provider.id ? provider : p))
      : [...providers, provider],
  );
}

/** Delete a provider along with its active models. */
export async function deleteProvider(id: string): Promise<void> {
  const { providers, activeModels, defaultModel } = currentConfig();
  await saveModels(
    activeModels.filter((ref) => parseModelRef(ref).providerId !== id),
    defaultModel,
  );
  await saveProviders(providers.filter((p) => p.id !== id));
  localStorage.removeItem(cacheKey(id));
}

export async function setModelActive(ref: string, active: boolean): Promise<void> {
  const { activeModels, defaultModel } = currentConfig();
  const others = activeModels.filter((m) => m !== ref);
  await saveModels(active ? [...others, ref] : others, defaultModel);
}

export async function setDefaultModel(ref: string): Promise<void> {
  const { activeModels } = currentConfig();
  await saveModels(activeModels.includes(ref) ? activeModels : [...activeModels, ref], ref);
}

/** Turn the single OpenRouter key of older versions into a provider. Run at startup. */
export async function migrateOpenRouterKey(): Promise<void> {
  const { getSetting, setSetting } = useSettingsStore.getState();
  const apiKey = getSetting("openrouter_api_key", "");
  if (!apiKey || getSetting(PROVIDERS_KEY, "")) return;

  const id = "openrouter";
  const refs = [
    getSetting(DEFAULT_KEY, "") || "deepseek/deepseek-v4-flash",
    ...getSetting(ACTIVE_KEY, "").split(","),
  ]
    .map((model) => model.trim())
    // OpenRouter ids never look like this; early multi-provider builds saved such references.
    .filter((model) => model && !/^(openai|anthropic|openrouter|custom):/.test(model))
    .map((model) => modelRef(id, model));
  await saveModels([...new Set(refs)], refs[0] ?? null);
  await saveProviders([
    { id, type: "openrouter", name: "OpenRouter", apiKey, baseUrl: "", compatibility: "openai" },
  ]);
  await setSetting("openrouter_api_key", "");
}

// ─── Model references ───────────────────────────────────────────────

/** A model is stored as `providerId:model`, since providers share model names. */
export function modelRef(providerId: string, model: string): string {
  return `${providerId}:${model}`;
}

export function parseModelRef(ref: string): { providerId: string; model: string } {
  const separator = ref.indexOf(":");
  return { providerId: ref.slice(0, separator), model: ref.slice(separator + 1) };
}

/** Short name for pickers, without a vendor prefix. */
export function modelLabel(ref: string): string {
  const { model } = parseModelRef(ref);
  return model.split("/").pop() || model;
}

export function findProvider(config: AiConfig, ref: string | null): AiProvider | undefined {
  if (!ref) return undefined;
  const { providerId } = parseModelRef(ref);
  return config.providers.find((p) => p.id === providerId);
}

// ─── Connections ────────────────────────────────────────────────────

/** Accepts what people paste: with or without `/v1`, or a full endpoint. */
export function normalizeBaseUrl(input: string, compatibility: AiCompatibility): string {
  const url = input
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/(chat\/completions|messages|models)$/, "");
  if (!url) return "";
  const hasVersion = /\/v\d+[a-z]*$/.test(url);
  const hasPath = /^https?:\/\/[^/]+\/./.test(url);
  // Anthropic-style base URLs leave out /v1 even when they have a path.
  return hasVersion || (compatibility === "openai" && hasPath) ? url : `${url}/v1`;
}

/** What is still missing before this provider can be used, if anything. */
export function providerProblem(provider: Omit<AiProvider, "id">): string | null {
  if (provider.type !== "custom") return provider.apiKey.trim() ? null : "API key is required";
  if (!provider.baseUrl.trim()) return "Base URL is required";
  return /^https?:\/\/[^/]/.test(provider.baseUrl.trim())
    ? null
    : "Base URL must start with http:// or https://";
}

/** Why a chat with this model can't start, if it can't. */
export function modelProblem(config: AiConfig, ref: string | null): string | null {
  if (config.providers.length === 0) return "No AI provider added";
  const provider = findProvider(config, ref);
  return provider ? providerProblem(provider) : "No active AI model";
}

interface AiConnection {
  protocol: "openai-responses" | "openai-chat" | "anthropic";
  baseUrl: string;
  headers: Record<string, string>;
}

export function getConnection(provider: Omit<AiProvider, "id">): AiConnection {
  const apiKey = provider.apiKey.trim();
  const bearer: Record<string, string> = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
  const anthropic: Record<string, string> = {
    "anthropic-version": "2023-06-01",
    ...(apiKey ? { "x-api-key": apiKey } : {}),
  };

  switch (provider.type) {
    case "openai":
      return {
        protocol: "openai-responses",
        baseUrl: "https://api.openai.com/v1",
        headers: bearer,
      };
    case "anthropic":
      return {
        protocol: "anthropic",
        baseUrl: "https://api.anthropic.com/v1",
        headers: anthropic,
      };
    case "openrouter":
      return {
        protocol: "openai-chat",
        baseUrl: "https://openrouter.ai/api/v1",
        headers: { ...bearer, "HTTP-Referer": "https://badami.app", "X-Title": "Badami" },
      };
    case "custom": {
      const isAnthropic = provider.compatibility === "anthropic";
      return {
        protocol: isAnthropic ? "anthropic" : "openai-chat",
        baseUrl: normalizeBaseUrl(provider.baseUrl, provider.compatibility),
        // Anthropic-style gateways differ in which of the two headers they read.
        headers: isAnthropic ? { ...anthropic, ...bearer } : bearer,
      };
    }
  }
}

// ─── Models ─────────────────────────────────────────────────────────

export interface AiModel {
  id: string;
  name: string;
  contextLength?: number;
  maxOutput?: number;
  /** USD per token */
  pricing?: { prompt: number; completion: number };
}

const CACHE_TTL = 1000 * 60 * 60; // 1 hour
const cacheKey = (providerId: string) => `badami_ai_models:${providerId}`;

function readCache(providerId: string): { fetchedAt: number; models: AiModel[] } | null {
  try {
    return JSON.parse(localStorage.getItem(cacheKey(providerId)) ?? "null");
  } catch {
    return null;
  }
}

/** Details of a model from the last fetched list, if it was in there. */
export function getCachedModel(ref: string): AiModel | undefined {
  const { providerId, model } = parseModelRef(ref);
  return readCache(providerId)?.models.find((m) => m.id === model);
}

/** The provider's models. Uses a recent list unless `force` is set. */
export async function fetchModels(provider: AiProvider, force = false): Promise<AiModel[]> {
  const cache = readCache(provider.id);
  if (!force && cache && Date.now() - cache.fetchedAt < CACHE_TTL) return cache.models;
  const models = await requestModels(provider);
  localStorage.setItem(cacheKey(provider.id), JSON.stringify({ fetchedAt: Date.now(), models }));
  return models;
}

// OpenAI lists every model it hosts, and nothing marks which ones can chat.
const NOT_CHAT =
  /embedding|moderation|whisper|transcribe|tts|audio|realtime|image|dall-e|sora|babbage|davinci|instruct/;

/** Call the provider's `/models`. Also serves as a check of the connection and key. */
export async function requestModels(provider: Omit<AiProvider, "id">): Promise<AiModel[]> {
  const problem = providerProblem(provider);
  if (problem) throw new Error(problem);

  const { protocol, baseUrl, headers } = getConnection(provider);
  // OpenRouter's list is public, so it says nothing about the key.
  if (provider.type === "openrouter") await requestAi({ url: `${baseUrl}/auth/key`, headers });
  const query = protocol === "anthropic" ? "?limit=1000" : "";
  const body = await requestAi({ url: `${baseUrl}/models${query}`, headers });

  let models: AiModel[];
  try {
    models = parseModels(JSON.parse(body));
  } catch {
    throw new Error(`${baseUrl}/models did not return a model list`);
  }
  if (provider.type === "openai") models = models.filter((m) => !NOT_CHAT.test(m.id));
  return models.sort((a, b) => a.name.localeCompare(b.name));
}

function parseModels(json: any): AiModel[] {
  const list: any[] = Array.isArray(json) ? json : (json.data ?? json.models);
  return list
    .map((m) => ({ ...m, id: m.id ?? m.name }))
    .filter((m) => typeof m.id === "string" && m.id)
    .map((m) => ({
      id: m.id,
      name: m.display_name || m.name || m.id,
      contextLength: m.context_length || m.max_input_tokens || undefined,
      maxOutput: m.top_provider?.max_completion_tokens || m.max_tokens || undefined,
      pricing: m.pricing
        ? {
            prompt: parseFloat(m.pricing.prompt) || 0,
            completion: parseFloat(m.pricing.completion) || 0,
          }
        : undefined,
    }));
}
