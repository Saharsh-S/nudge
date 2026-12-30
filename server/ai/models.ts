// Shared by the server, desktop app and screen, so nothing here may use Node or SDK imports.

export const PROVIDERS = ["claude", "openai", "gemini"] as const;
export type Provider = (typeof PROVIDERS)[number];

export type ModelOption = {
  id: string;
  label: string;
  note: string;
};

export type ProviderMeta = {
  id: Provider;
  label: string;
  vendor: string;
  envVar: string;
  keyPlaceholder: string;
  keyUrl: string;
  keyUrlLabel: string;
  defaultModel: string;
  models: readonly ModelOption[];
};

export type AgentSelection = {
  provider: Provider;
  model: string;
};

export type AgentStatus = AgentSelection & {
  connected: Record<Provider, boolean>;
};

export const PROVIDER_CATALOG: Record<Provider, ProviderMeta> = {
  claude: {
    id: "claude",
    label: "Claude",
    vendor: "Anthropic",
    envVar: "ANTHROPIC_API_KEY",
    keyPlaceholder: "sk-ant-…",
    keyUrl: "https://platform.claude.com/keys/api-keys",
    keyUrlLabel: "platform.claude.com",
    defaultModel: "claude-opus-5-6",
    models: [
      { id: "claude-opus-5-6", label: "Claude Opus 5.6", note: "Strongest writing and nuance" },
      { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6", note: "Fast and balanced for everyday outreach" },
      { id: "claude-haiku-4-5", label: "Claude Haiku 4.5", note: "Quickest and lowest cost" },
    ],
  },
  openai: {
    id: "openai",
    label: "ChatGPT",
    vendor: "OpenAI",
    envVar: "OPENAI_API_KEY",
    keyPlaceholder: "sk-…",
    keyUrl: "https://platform.openai.com/api-keys",
    keyUrlLabel: "platform.openai.com",
    defaultModel: "gpt-5",
    models: [
      { id: "gpt-5", label: "GPT-5", note: "OpenAI flagship for writing and reasoning" },
      { id: "gpt-4.1", label: "GPT-4.1", note: "Strong instruction following and editing" },
      { id: "gpt-4.1-mini", label: "GPT-4.1 mini", note: "Fast and budget-friendly" },
    ],
  },
  gemini: {
    id: "gemini",
    label: "Gemini",
    vendor: "Google",
    envVar: "GEMINI_API_KEY",
    keyPlaceholder: "AQ.… or AIza…",
    keyUrl: "https://aistudio.google.com/apikey",
    keyUrlLabel: "aistudio.google.com",
    defaultModel: "gemini-helium",
    models: [
      { id: "gemini-helium", label: "Gemini Helium", note: "Default — fast, smart, and free-tier friendly" },
      { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite", note: "Fastest and lowest cost (free-tier friendly)" },
      { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash", note: "Strong balanced Flash model" },
      { id: "gemini-4-neon", label: "Gemini Neon", note: "Frontier speed and writing quality (paid tier)" },
      { id: "gemini-4-carbon", label: "Gemini Carbon", note: "Deepest reasoning and fact-checking (paid tier)" },
    ],
  },
};

export const DEFAULT_AGENT: AgentSelection = {
  provider: "claude",
  model: PROVIDER_CATALOG.claude.defaultModel,
};

export function isValidSelection(provider: string, model: string): provider is Provider {
  if (!(provider in PROVIDER_CATALOG)) return false;
  return PROVIDER_CATALOG[provider as Provider].models.some((m) => m.id === model);
}

export function providerLabel(provider: Provider): string {
  return PROVIDER_CATALOG[provider].label;
}
