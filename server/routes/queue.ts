import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { z } from "zod";
import { retryPrep, saveForLater } from "../prepare.ts";
import { MAX_SOURCE_LENGTH } from "../prospectTypes.ts";
import { markQueue, readQueue, saveDailyGoal, unmarkQueue } from "../queue.ts";
import { MAX_DAILY_GOAL } from "../queueTypes.ts";
import { privacyAccepted } from "./samples.ts";

const Later = z.object({ text: z.string().trim().min(1).max(MAX_SOURCE_LENGTH) });
const Goal = z.object({ goal: z.number().int().min(1).max(MAX_DAILY_GOAL) });
const Mark = z.object({ kind: z.enum(["later", "dismiss"]) });
const Id = z.coerce.number().int().positive().catch(0);

export function queueRoutes(db: DatabaseSync, prepare: () => Promise<void>) {
  const routes = new Hono();

  routes.get("/queue", (c) => {
    void prepare(); // Picks up anyone left waiting, such as from before the agent was connected.
    return c.json(readQueue(db));
  });

  routes.put("/queue/goal", async (c) => {
    const body = Goal.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: `Choose a goal from 1 to ${MAX_DAILY_GOAL}.` }, 400);
    saveDailyGoal(db, body.data.goal);
    return c.json(readQueue(db));
  });

  routes.post("/queue/later", async (c) => {
    const body = Later.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Paste some text about one person, up to 50,000 characters." }, 400);
    if (!privacyAccepted(db)) return c.json({ error: "Read and accept the privacy notice first." }, 400);
    const id = saveForLater(db, body.data.text);
    void prepare();
    return c.json({ id }, 201);
  });

  routes.post("/queue/:id/retry", (c) => {
    if (!retryPrep(db, Id.parse(c.req.param("id")))) return c.json({ error: "There's nothing to retry for this person." }, 409);
    void prepare();
    return c.json(readQueue(db));
  });

  routes.post("/queue/:id/marks", async (c) => {
    const body = Mark.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "I couldn't read that request." }, 400);
    const mark = markQueue(db, Id.parse(c.req.param("id")), body.data.kind);
    return mark === null ? c.json({ error: "That person is no longer saved." }, 404) : c.json({ mark }, 201);
  });

  routes.delete("/queue/marks/:id", (c) =>
    unmarkQueue(db, Id.parse(c.req.param("id"))) ? c.body(null, 204) : c.json({ error: "That was already undone." }, 404),
  );

  return routes;
}
