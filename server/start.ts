import type { Server } from "node:http";
import type Anthropic from "@anthropic-ai/sdk";
import { serve } from "@hono/node-server";
import { createClaudeClient, hasCredentials } from "./ai/client.ts";
import { createApp } from "./app.ts";
import { DB_PATH, HOST, PORT } from "./config.ts";
import { openDatabase } from "./db.ts";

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

/** Starts the local server. Used by both the desktop app and the browser version. */
export async function startServer({ dev = false, onChange = () => {} } = {}): Promise<{
  url: string;
  claude: Anthropic;
  stop: () => void;
}> {
  const db = openDatabase(DB_PATH);
  const claude = createClaudeClient();
  const app = createApp(db, claude, { dev, connected: () => hasCredentials(claude), onChange });
  try {
    const server = await new Promise<Server>((resolve, reject) => {
      const starting = serve({ fetch: app.fetch, hostname: HOST, port: PORT }, () => resolve(starting)) as Server;
      starting.once("error", reject);
    });
    return {
      url: `http://${HOST}:${PORT}`,
      claude,
      stop() {
        server.close();
        server.closeAllConnections();
        db.close();
      },
    };
  } catch (error) {
    db.close();
    throw explainStartError(error as NodeJS.ErrnoException);
  }
}
