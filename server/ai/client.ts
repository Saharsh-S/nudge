import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";

const ENV_FILE = path.resolve(import.meta.dirname, "../../.env");

/** Finds ANTHROPIC_API_KEY (from .env or the terminal) or an `ant auth login` sign-in. */
export function createClaudeClient(): Anthropic {
  if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  // A blank line copied from .env.example must not hide a working sign-in.
  if (process.env.ANTHROPIC_API_KEY?.trim() === "") delete process.env.ANTHROPIC_API_KEY;
  return new Anthropic();
}

/** Whether there is anything to connect with. Doesn't check that Claude accepts it. */
export function hasCredentials(claude: Anthropic): boolean {
  if (claude.apiKey || claude.authToken) return true;
  const folder =
    process.env.ANTHROPIC_CONFIG_DIR ??
    (process.platform === "win32"
      ? path.join(process.env.APPDATA ?? os.homedir(), "Anthropic")
      : path.join(os.homedir(), ".config", "anthropic"));
  return fs.existsSync(path.join(folder, "credentials"));
}
