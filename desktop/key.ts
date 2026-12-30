import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI } from "@google/genai";
import { app, safeStorage } from "electron";
import OpenAI from "openai";
import type { AiClients } from "../server/ai/client.ts";
import { explainError } from "../server/ai/errors.ts";
import { PROVIDERS, type Provider } from "../server/ai/models.ts";

const KEY_FILES: Record<Provider, string> = {
  claude: "claude-key",
  openai: "openai-key",
  gemini: "gemini-key",
};

/** Google now gives out keys starting with "AQ.". Older ones start with "AIza". */
const GEMINI_KEY = /^(AQ\.|AIza)[\w.-]+$/;

const keyFile = (provider: Provider) => path.join(app.getPath("userData"), KEY_FILES[provider]);

/** Reads a saved key for one provider. Encrypted by the system: Keychain on Mac, DPAPI on Windows. */
export async function loadKey(provider: Provider = "claude"): Promise<string | null> {
  const file = keyFile(provider);
  if (!fs.existsSync(file)) return null;
  try {
    return (await safeStorage.decryptStringAsync(fs.readFileSync(file))).result;
  } catch {
    console.error(`The saved ${provider} key couldn't be read. Connect again to replace it.`);
    return null;
  }
}

/** Loads all saved provider keys into the multi-provider AI hub at startup. */
export async function loadAllKeys(ai: AiClients): Promise<void> {
  for (const provider of PROVIDERS) {
    const key = await loadKey(provider);
    if (key) ai.setKey(provider, key);
  }
}

/** Permanently deletes all saved API key files from userData and clears in-memory credentials. */
export function deleteAllKeys(ai?: AiClients): void {
  for (const provider of PROVIDERS) {
    fs.rmSync(keyFile(provider), { force: true });
  }
  ai?.clearKeys();
}

/** Returns "" once the key works and is saved, or a plain message to show. Never logs the key. */
export async function connect(ai: AiClients, input: string, provider: Provider = "claude"): Promise<string> {
  const key = input.trim();
  if (provider === "claude" && !/^sk-ant-[\w-]+$/.test(key)) {
    return "That doesn't look like a Claude API key. It should start with sk-ant-.";
  }
  if (provider === "openai" && !/^sk-[\w-]+$/.test(key)) {
    return "That doesn't look like an OpenAI API key. It should start with sk-.";
  }
  if (provider === "gemini" && !GEMINI_KEY.test(key)) {
    return "That doesn't look like a Gemini API key. It should start with AQ. or AIza.";
  }

  try {
    // Listing models is free and verifies the provider accepts this key.
    if (provider === "claude") {
      await new Anthropic({ apiKey: key, maxRetries: 1 }).models.list({ limit: 1 });
    } else if (provider === "openai") {
      await new OpenAI({ apiKey: key, maxRetries: 1 }).models.list();
    } else {
      await new GoogleGenAI({ apiKey: key }).models.list({ config: { pageSize: 1 } });
    }
  } catch (cause) {
    return explainError(cause, provider).message;
  }

  try {
    fs.writeFileSync(keyFile(provider), await safeStorage.encryptStringAsync(key), { mode: 0o600 });
  } catch {
    return "The key works, but your computer wouldn't store it securely, so it wasn't saved.";
  }
  ai.setKey(provider, key);
  return "";
}
