import type { DatabaseSync } from "node:sqlite";
import type Anthropic from "@anthropic-ai/sdk";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { DEV_SCREEN_PORT, PORT, WEB_DIR } from "./config.ts";
import { profileRoutes } from "./routes/profile.ts";
import { samplesRoutes } from "./routes/samples.ts";

const LOCAL_NAMES = ["127.0.0.1", "localhost"];

export function createApp(db: DatabaseSync, claude: Anthropic, { dev = false } = {}) {
  const hosts = new Set(LOCAL_NAMES.map((name) => `${name}:${PORT}`));
  const origins = new Set([...hosts].map((host) => `http://${host}`));
  if (dev) for (const name of LOCAL_NAMES) origins.add(`http://${name}:${DEV_SCREEN_PORT}`);

  const app = new Hono();

  // Stops other websites open in the browser from talking to this server.
  app.use(async (c, next) => {
    const origin = c.req.header("origin");
    if (!hosts.has(c.req.header("host") ?? "") || (origin !== undefined && !origins.has(origin))) {
      return c.json({ error: "This request did not come from the app." }, 403);
    }
    await next();
  });

  app.get("/api/status", (c) => {
    try {
      const row = db.prepare("SELECT value FROM app_info WHERE key = 'created_at'").get();
      return c.json({ server: true, database: row !== undefined });
    } catch (error) {
      console.error("Database check failed:", error);
      return c.json({ server: true, database: false });
    }
  });

  app.route("/api", samplesRoutes(db));
  app.route("/api/profile", profileRoutes(db, claude));
  app.onError((error, c) => {
    console.error("Request failed:", error);
    return c.json({ error: "Something went wrong. Check the terminal for details." }, 500);
  });

  app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));
  app.use(serveStatic({ root: WEB_DIR }));
  return app;
}
