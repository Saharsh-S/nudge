import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI } from "@google/genai";
import OpenAI from "openai";
import {
  type AgentSelection,
  type AgentStatus,
  DEFAULT_AGENT,
  isValidSelection,
  type Provider,
  PROVIDER_CATALOG,
} from "./models.ts";

const ENV_FILE = path.resolve(import.meta.dirname, "../../.env");

export type UsageEntry = {
  provider: Provider;
  model: string;
  task: string;
  inputTokens: number;
  outputTokens: number;
};

export type AiClients = {
  claude: Anthropic;
  openai: OpenAI | null;
  gemini: GoogleGenAI | null;
  /** Active central provider and model. */
  selection: AgentSelection;
  /** Updates the in-memory SDK client for a provider after connecting a new key. */
  setKey: (provider: Provider, key: string) => void;
  /** Clears all in-memory API keys and resets the selected agent to default. */
  clearKeys: () => void;
  /** Checks whether a provider has credentials ready (without hitting the network). */
  hasKey: (provider: Provider) => boolean;
  /** Current provider, model, and per-provider connection flags. */
  status: () => AgentStatus;
  /** Optional listener invoked with token counts after every completed AI call (never message text). */
  onUsage?: (entry: UsageEntry) => void;
};

/** Accepts either the full multi-provider hub or a raw Anthropic client (used by existing tests). */
export type AiClient = Anthropic | AiClients;

function loadEnvOnce(): void {
  if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  // Blank lines copied from .env.example must not hide real credentials.
  for (const name of ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY"] as const) {
    if (process.env[name]?.trim() === "") delete process.env[name];
  }
}

/** Finds ANTHROPIC_API_KEY (from .env or the terminal) or an `ant auth login` sign-in. */
export function createClaudeClient(): Anthropic {
  loadEnvOnce();
  return new Anthropic();
}

/** Whether there is anything to connect to Claude with. Doesn't check that Claude accepts it. */
export function hasCredentials(claude: Anthropic): boolean {
  if (claude.apiKey || claude.authToken) return true;
  const folder =
    process.env.ANTHROPIC_CONFIG_DIR ??
    (process.platform === "win32"
      ? path.join(process.env.APPDATA ?? os.homedir(), "Anthropic")
      : path.join(os.homedir(), ".config", "anthropic"));
  return fs.existsSync(path.join(folder, "credentials"));
}

export function readAgentSelection(db: DatabaseSync): AgentSelection {
  try {
    const provider = String(db.prepare("SELECT value FROM app_info WHERE key = 'agent_provider'").get()?.value ?? "");
    const model = String(db.prepare("SELECT value FROM app_info WHERE key = 'agent_model'").get()?.value ?? "");
    if (isValidSelection(provider, model)) return { provider, model };
    if (provider in PROVIDER_CATALOG) {
      const valid = provider as Provider;
      return { provider: valid, model: PROVIDER_CATALOG[valid].defaultModel };
    }
  } catch {
    // Database may be closed or damaged; let /api/status report that cleanly.
  }
  return { ...DEFAULT_AGENT };
}

export function saveAgentSelection(db: DatabaseSync, { provider, model }: AgentSelection): void {
  const upsert = db.prepare("INSERT INTO app_info VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value");
  upsert.run("agent_provider", provider);
  upsert.run("agent_model", model);
}

/** Builds the multi-provider AI hub using the official Anthropic, OpenAI, and Google GenAI SDKs. */
export function createAiClients(options: {
  claude?: Anthropic;
  openai?: OpenAI | null;
  gemini?: GoogleGenAI | null;
  selection?: AgentSelection;
} = {}): AiClients {
  loadEnvOnce();
  const claude = options.claude ?? new Anthropic();
  let openai: OpenAI | null =
    options.openai !== undefined
      ? options.openai
      : process.env.OPENAI_API_KEY
        ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
        : null;
  let gemini: GoogleGenAI | null =
    options.gemini !== undefined
      ? options.gemini
      : process.env.GEMINI_API_KEY
        ? new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY })
        : null;

  const hub: AiClients = {
    claude,
    get openai() {
      return openai;
    },
    set openai(next: OpenAI | null) {
      openai = next;
    },
    get gemini() {
      return gemini;
    },
    set gemini(next: GoogleGenAI | null) {
      gemini = next;
    },
    selection: options.selection ? { ...options.selection } : { ...DEFAULT_AGENT },
    setKey(provider, key) {
      const clean = key.trim();
      if (provider === "claude") {
        claude.apiKey = clean;
      } else if (provider === "openai") {
        openai = clean ? new OpenAI({ apiKey: clean }) : null;
      } else {
        gemini = clean ? new GoogleGenAI({ apiKey: clean }) : null;
      }
    },
    clearKeys() {
      claude.apiKey = null;
      claude.authToken = null;
      openai = null;
      gemini = null;
      hub.selection = { ...DEFAULT_AGENT };
    },
    hasKey(provider) {
      if (provider === "claude") return hasCredentials(claude);
      if (provider === "openai") return openai !== null;
      return gemini !== null;
    },
    status() {
      return {
        provider: hub.selection.provider,
        model: hub.selection.model,
        connected: {
          claude: hub.hasKey("claude"),
          openai: hub.hasKey("openai"),
          gemini: hub.hasKey("gemini"),
        },
      };
    },
  };
  return hub;
}

export function isAiClients(client: AiClient): client is AiClients {
  return "selection" in client && "claude" in client;
}

export function asAiClients(client: AiClient): AiClients {
  if (isAiClients(client)) return client;
  return createAiClients({ claude: client, openai: null, gemini: null, selection: { ...DEFAULT_AGENT } });
}
