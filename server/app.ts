import type { DatabaseSync } from "node:sqlite";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { type AiClient, asAiClients, readAgentSelection } from "./ai/client.ts";
import { setLogSink } from "./ai/log.ts";
import type { AppLogger } from "./appLog.ts";
import { DEV_SCREEN_PORT, PORT, WEB_DIR } from "./config.ts";
import type { ManagedDatabase } from "./db.ts";
import { type Activity, nextStep } from "./nextStep.ts";
import { createPreparer } from "./prepare.ts";
import { agentRoutes } from "./routes/agent.ts";
import { dataRoutes } from "./routes/data.ts";
import { draftRoutes } from "./routes/drafts.ts";
import { followUpRoutes } from "./routes/followUps.ts";
import { profileRoutes } from "./routes/profile.ts";
import { prospectRoutes } from "./routes/prospects.ts";
import { queueRoutes } from "./routes/queue.ts";
import { researchRoutes } from "./routes/research.ts";
import { resultRoutes } from "./routes/results.ts";
import { ruleRoutes } from "./routes/rules.ts";
import { samplesRoutes } from "./routes/samples.ts";
import { trackerRoutes } from "./routes/tracker.ts";
import { trialRoutes } from "./routes/trial.ts";
import { recordAiUsage } from "./trial.ts";

const LOCAL_NAMES = ["127.0.0.1", "localhost"];

type Options = {
  dev?: boolean;
  connected?: () => boolean;
  onChange?: () => void;
  managed?: ManagedDatabase;
  logger?: AppLogger;
  onDeleteKeys?: () => void | Promise<void>;
};

export function createApp(
  db: DatabaseSync,
  client: AiClient,
  { dev = false, connected = () => true, onChange = () => {}, managed, logger, onDeleteKeys }: Options = {},
) {
  const ai = asAiClients(client);
  ai.selection = readAgentSelection(db);
  ai.onUsage = (entry) => recordAiUsage(db, entry);
  if (logger) setLogSink((category, message) => logger.write(category, message));

  const activity: Activity = { learning: false, finding: false, drafting: null, connected, onChange };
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
    if (c.req.method !== "GET") onChange();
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

  app.get("/api/next-step", (c) => c.json(nextStep(db, activity)));
  app.route("/api", agentRoutes(db, ai));
  app.route("/api/data", dataRoutes(db, ai, { managed, logger, onDeleteKeys }));
  app.route("/api/results", resultRoutes(db));
  app.route("/api/tracker", trackerRoutes(db));
  app.route("/api", samplesRoutes(db, connected));
  app.route("/api", followUpRoutes(db));
  const prepare = createPreparer(db, ai, activity);
  app.route("/api", queueRoutes(db, prepare));
  app.route("/api", ruleRoutes(db, ai, activity));
  app.route("/api", trialRoutes(db));
  app.route("/api/profile", profileRoutes(db, ai, activity));
  app.route("/api/prospects", prospectRoutes(db, ai, activity));
  app.route("/api", researchRoutes(db, ai, activity));
  app.route("/api", draftRoutes(db, ai, activity));
  app.onError((error, c) => {
    console.error("Request failed:", error);
    logger?.write("error", `Request failed on ${c.req.path}`);
    return c.json({ error: "Something went wrong. Check the terminal for details." }, 500);
  });

  app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));
  app.use(serveStatic({ root: WEB_DIR }));
  return app;
}
