import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { z } from "zod";
import { type AiClients, readAgentSelection } from "../ai/client.ts";
import type { AppLogger } from "../appLog.ts";
import {
  createBackup,
  deleteAllData,
  exportAllData,
  listBackups,
  MAX_BACKUPS,
  restoreBackup,
} from "../backups.ts";
import type { ManagedDatabase } from "../db.ts";

const RestoreBody = z.object({ name: z.string().trim().min(1) });
const DeleteBody = z.object({ confirm: z.literal("DELETE") });

export type DataRouteOptions = {
  managed?: ManagedDatabase;
  logger?: AppLogger;
  onDeleteKeys?: () => void | Promise<void>;
};

export function dataRoutes(
  db: DatabaseSync,
  ai: AiClients,
  { managed, logger, onDeleteKeys }: DataRouteOptions = {},
): Hono {
  const app = new Hono();

  app.get("/backups", (c) => {
    if (!managed) {
      return c.json({ backups: [], maxBackups: MAX_BACKUPS, supported: false });
    }
    return c.json({
      backups: listBackups(managed.file),
      maxBackups: MAX_BACKUPS,
      supported: true,
    });
  });

  app.post("/backups", async (c) => {
    if (!managed) return c.json({ error: "Backups aren't available in this mode." }, 400);
    try {
      const created = await createBackup(managed, { logger });
      return c.json({ created, backups: listBackups(managed.file) });
    } catch (error) {
      return c.json({ error: (error as Error).message }, 500);
    }
  });

  app.post("/restore", async (c) => {
    if (!managed) return c.json({ error: "Backups aren't available in this mode." }, 400);
    const body = RestoreBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Choose a backup to restore." }, 400);
    try {
      await restoreBackup(managed, body.data.name, { logger });
      ai.selection = readAgentSelection(managed.db);
      return c.json({ restored: body.data.name, backups: listBackups(managed.file) });
    } catch (error) {
      return c.json({ error: (error as Error).message }, 400);
    }
  });

  app.get("/export", (c) => {
    const activeDb = managed ? managed.db : db;
    const payload = exportAllData(activeDb, { logger });
    const today = new Date().toISOString().slice(0, 10);
    c.header("Content-Type", "application/json; charset=utf-8");
    c.header("Content-Disposition", `attachment; filename="coffeechat-export-${today}.json"`);
    return c.body(JSON.stringify(payload, null, 2));
  });

  app.post("/delete", async (c) => {
    if (!managed) return c.json({ error: "Full data deletion isn't available in this mode." }, 400);
    const body = DeleteBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) {
      return c.json({ error: "Type DELETE to confirm deleting all your data." }, 400);
    }
    await deleteAllData(managed, {
      logger,
      onDeleteKeys: async () => {
        ai.clearKeys();
        await onDeleteKeys?.();
      },
    });
    return c.body(null, 204);
  });

  app.get("/log", (c) => {
    return c.json({ lines: logger ? logger.read(120) : [] });
  });

  return app;
}
