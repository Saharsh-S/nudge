import { serve } from "@hono/node-server";
import { createClaudeClient } from "./ai/client.ts";
import { createApp } from "./app.ts";
import { DB_PATH, HOST, PORT } from "./config.ts";
import { openDatabase } from "./db.ts";

function explainStartError(error: NodeJS.ErrnoException): unknown {
  if (error.code === "EADDRINUSE") {
    return `Port ${PORT} is already in use. CoffeeChat AI may already be running in another terminal.`;
  }
  // Windows can set ports aside for itself.
  if (error.code === "EACCES") {
    return `Your computer won't let the app use port ${PORT}. See "The port is not available" in README.md.`;
  }
  return error;
}

const dev = process.env.COFFEECHAT_DEV === "1";
const db = openDatabase(DB_PATH);

const server = serve({ fetch: createApp(db, createClaudeClient(), { dev }).fetch, hostname: HOST, port: PORT }, () => {
  if (!dev) console.log(`\nCoffeeChat AI is running at http://${HOST}:${PORT}\nPress Ctrl+C to stop.\n`);
});

server.on("error", (error: NodeJS.ErrnoException) => {
  console.error(explainStartError(error));
  process.exit(1);
});

function stop() {
  db.close();
  process.exit(0);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
process.on("SIGHUP", stop); // The terminal window was closed.
