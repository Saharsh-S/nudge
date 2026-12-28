import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { z } from "zod";
import type { AiClient } from "../ai/client.ts";
import { findRules } from "../ai/findRules.ts";
import { CHANNELS } from "../channels.ts";
import type { Activity } from "../nextStep.ts";
import { markSeen, readChanges, readRules, readRuleState, saveAsSample, saveRules, updateRule } from "../rules.ts";
import { MAX_RULE_LENGTH, MIN_RULE_MESSAGES } from "../ruleTypes.ts";
import { privacyAccepted } from "./samples.ts";

const Update = z
  .object({
    status: z.enum(["proposed", "active", "off", "rejected"]).optional(),
    text: z.string().trim().min(1).max(MAX_RULE_LENGTH).optional(),
    channel: z.enum(CHANNELS).nullable().optional(),
  })
  .refine((update) => Object.values(update).some((value) => value !== undefined));
const Id = z.coerce.number().int().positive().catch(0);

export function ruleRoutes(db: DatabaseSync, claude: AiClient, activity: Activity) {
  const routes = new Hono();

  routes.get("/rules", (c) => c.json(readRuleState(db)));

  // Answers with { type: "done", found } or an AiError.
  routes.post("/rules/find", async (c) => {
    if (!privacyAccepted(db)) return c.json({ error: "Read and accept the privacy notice first." }, 400);
    const changes = readChanges(db);
    if (changes.length < MIN_RULE_MESSAGES) {
      return c.json({ error: `I need at least ${MIN_RULE_MESSAGES} sent messages that you changed first.` }, 400);
    }
    if (activity.learning) return c.json({ error: "I'm already reading your messages. Give it a minute." }, 409);
    activity.learning = true;
    activity.onChange();
    try {
      const reply = await findRules(claude, changes, readRules(db), c.req.raw.signal);
      if (!reply) return c.json({ error: "Cancelled." }, 409);
      if ("type" in reply) return c.json(reply);
      const found = saveRules(db, reply.found);
      markSeen(db, changes[0]!.eventId);
      return c.json({ type: "done", found });
    } finally {
      activity.learning = false;
    }
  });

  // "Not now": waits until there are more changes.
  routes.post("/rules/later", (c) => {
    markSeen(db, readChanges(db)[0]?.eventId ?? 0);
    return c.body(null, 204);
  });

  routes.put("/rules/:id", async (c) => {
    const body = Update.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: `A rule needs some text, up to ${MAX_RULE_LENGTH} characters.` }, 400);
    return updateRule(db, Id.parse(c.req.param("id")), body.data)
      ? c.body(null, 204)
      : c.json({ error: "That rule is no longer saved." }, 404);
  });

  routes.post("/trial/events/:id/sample", (c) =>
    saveAsSample(db, Id.parse(c.req.param("id")))
      ? c.body(null, 204)
      : c.json({ error: "Only a sent message you rated \"Sounds like me\" can be saved as a sample." }, 409),
  );

  return routes;
}
