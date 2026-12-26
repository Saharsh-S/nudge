import type { Server } from "node:http";
import path from "node:path";
import type Anthropic from "@anthropic-ai/sdk";
import { serve } from "@hono/node-server";
import { type AiClients, createAiClients, readAgentSelection } from "./ai/client.ts";
import { createApp } from "./app.ts";
import { createAppLogger } from "./appLog.ts";
import { createBackup } from "./backups.ts";
import { DB_PATH, HOST, PORT } from "./config.ts";
import { createManagedDatabase } from "./db.ts";

const DAILY_CHECK_MS = 60 * 60 * 1000;

function explainStartError(error: NodeJS.ErrnoException): Error {
  if (error.code === "EADDRINUSE") {
    return new Error(`Port ${PORT} is already in use. CoffeeChat AI may already be running.`);
  }
  // Windows can set ports aside for itself.
  if (error.code === "EACCES") {
    return new Error(
      `Your computer won't let the app use port ${PORT}. See "The port is not available" in README.md.`,
    );
  }
  return error;
}

type StartOptions = {
  dev?: boolean;
  onChange?: () => void;
  onDeleteKeys?: () => void | Promise<void>;
};

/** Starts the local server. Used by both the desktop app and the browser version. */
export async function startServer({ dev = false, onChange = () => {}, onDeleteKeys }: StartOptions = {}): Promise<{
  url: string;
  claude: Anthropic;
  ai: AiClients;
  stop: () => void;
}> {
  const managed = createManagedDatabase(DB_PATH);
  const logger = createAppLogger(path.dirname(DB_PATH));
  const ai = createAiClients({ selection: readAgentSelection(managed.db) });
  const app = createApp(managed.db, ai, {
    dev,
    connected: () => ai.hasKey(ai.selection.provider),
    onChange,
    managed,
    logger,
    onDeleteKeys,
  });

  const runDailyBackup = () =>
    createBackup(managed, { dailyOnly: true, logger }).catch((error) => {
      console.error("Daily backup failed:", error);
      logger.write("error", `Daily backup failed: ${(error as Error).message}`);
    });

  await runDailyBackup();
  const backupTimer = setInterval(() => void runDailyBackup(), DAILY_CHECK_MS);
  backupTimer.unref();

  try {
    const server = await new Promise<Server>((resolve, reject) => {
      const starting = serve({ fetch: app.fetch, hostname: HOST, port: PORT }, () => resolve(starting)) as Server;
      starting.once("error", reject);
    });
    logger.write("server", `Started on http://${HOST}:${PORT}`);
    return {
      url: `http://${HOST}:${PORT}`,
      claude: ai.claude,
      ai,
      stop() {
        clearInterval(backupTimer);
        server.close();
        server.closeAllConnections();
        managed.close();
      },
    };
  } catch (error) {
    clearInterval(backupTimer);
    managed.close();
    throw explainStartError(error as NodeJS.ErrnoException);
  }
}
