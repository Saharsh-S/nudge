import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { app, safeStorage } from "electron";
import { explainError } from "../server/ai/errors.ts";

const file = () => path.join(app.getPath("userData"), "claude-key");

/** Reads the saved key. Encrypted by the system: Keychain on Mac, DPAPI on Windows. */
export async function loadKey(): Promise<string | null> {
  if (!fs.existsSync(file())) return null;
  try {
    return (await safeStorage.decryptStringAsync(fs.readFileSync(file()))).result;
  } catch {
    console.error("The saved Claude key couldn't be read. Connect again to replace it.");
    return null;
  }
}

/** Returns "" once the key works and is saved, or a message to show. Never logs the key. */
export async function connect(claude: Anthropic, input: string): Promise<string> {
  const key = input.trim();
  if (!/^sk-ant-[\w-]+$/.test(key)) return "That doesn't look like a Claude API key. It should start with sk-ant-.";
  try {
    // Listing models is free, and shows whether Claude accepts the key.
    await new Anthropic({ apiKey: key, maxRetries: 1 }).models.list({ limit: 1 });
  } catch (cause) {
    return explainError(cause).message;
  }
  try {
    fs.writeFileSync(file(), await safeStorage.encryptStringAsync(key), { mode: 0o600 });
  } catch {
    return "The key works, but your computer wouldn't store it securely, so it wasn't saved.";
  }
  claude.apiKey = key;
  return "";
}
