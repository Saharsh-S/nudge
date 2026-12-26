import fs from "node:fs";
import path from "node:path";

const MAX_LINES = 400;

export type AppLogger = {
  file: string;
  write: (category: string, message: string) => void;
  read: (limit?: number) => string[];
  clear: () => void;
};

/**
 * Plain, human-readable activity log stored beside the database.
 * Never logs message text, pasted profiles, samples, or API keys.
 */
export function createAppLogger(dataDir: string): AppLogger {
  const file = path.join(dataDir, "app.log");

  function write(category: string, message: string): void {
    try {
      fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      const stamp = new Date().toISOString().replace("T", " ").slice(0, 19);
      const safeMsg = message.replace(/[\r\n]+/g, " ").trim().slice(0, 240);
      const line = `${stamp}  ${category.padEnd(8)} ${safeMsg}\n`;
      fs.appendFileSync(file, line, { encoding: "utf8", mode: 0o600 });

      // Keep the log compact and readable.
      const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
      if (lines.length > MAX_LINES) {
        fs.writeFileSync(file, `${lines.slice(-MAX_LINES).join("\n")}\n`, { encoding: "utf8", mode: 0o600 });
      }
    } catch {
      // Logging must never break an operation.
    }
  }

  function read(limit = 120): string[] {
    if (!fs.existsSync(file)) return [];
    try {
      const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
      return lines.slice(-limit);
    } catch {
      return [];
    }
  }

  function clear(): void {
    try {
      fs.rmSync(file, { force: true });
    } catch {
      // Ignore if already removed.
    }
  }

  return { file, write, read, clear };
}
