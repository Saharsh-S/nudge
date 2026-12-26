import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { z } from "zod";
import type { AiClient } from "../ai/client.ts";
import { learnVoice } from "../ai/learnVoice.ts";
import type { Activity } from "../nextStep.ts";
import {
  activate,
  decide,
  readDecisions,
  readSamples,
  readState,
  saveDraft,
  toMarkdown,
} from "../profile.ts";
import { MIN_SAMPLES } from "../profileTypes.ts";
import { privacyAccepted } from "./samples.ts";

const Decision = z.union([
  z.object({ text: z.string().trim().min(1).max(500) }),
  z.object({ status: z.enum(["pending", "confirmed", "rejected"]) }),
]);
const Id = z.coerce.number().int().positive().catch(0);
const MISSING = "That profile has changed. Reload the page.";

export function profileRoutes(db: DatabaseSync, claude: AiClient, activity: Activity) {
  const routes = new Hono();

  routes.get("/", (c) => c.json(readState(db)));

  // Answers with { type: "done" } or an AiError.
  routes.post("/learn", async (c) => {
    const samples = readSamples(db);
    if (!privacyAccepted(db)) return c.json({ error: "Read and accept the privacy notice first." }, 400);
    if (samples.length < MIN_SAMPLES) return c.json({ error: `Add at least ${MIN_SAMPLES} samples first.` }, 400);
    if (activity.learning) return c.json({ error: "The app is already learning your voice. Give it a minute." }, 409);
    activity.learning = true;
    activity.onChange();
    try {
      const reply = await learnVoice(claude, samples, readDecisions(db), c.req.raw.signal);
      if (!reply) return c.json({ error: "Cancelled." }, 409);
      if ("type" in reply) return c.json(reply);
      if (!saveDraft(db, reply.found)) {
        return c.json({ error: "No clear patterns found. Add a few more samples, then try again." }, 422);
      }
      return c.json({ type: "done" });
    } finally {
      activity.learning = false;
    }
  });

  routes.put("/:id/traits/:traitId", async (c) => {
    const body = Decision.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Each point needs some text, up to 500 characters." }, 400);
    const ok = decide(db, Id.parse(c.req.param("id")), c.req.param("traitId"), body.data);
    return ok ? c.body(null, 204) : c.json({ error: MISSING }, 404);
  });

  routes.post("/:id/approve", (c) =>
    activate(db, Id.parse(c.req.param("id")), "draft")
      ? c.body(null, 204)
      : c.json({ error: "Confirm or edit at least one point first." }, 409),
  );

  routes.post("/:id/restore", (c) =>
    activate(db, Id.parse(c.req.param("id")), "archived")
      ? c.body(null, 204)
      : c.json({ error: MISSING }, 409),
  );

  routes.delete("/draft", (c) => {
    db.prepare("DELETE FROM profiles WHERE status = 'draft'").run();
    return c.body(null, 204);
  });

  routes.delete("/", (c) => {
    db.prepare("DELETE FROM profiles").run();
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    return c.body(null, 204);
  });

  routes.get("/export", (c) => {
    const { active } = readState(db);
    if (!active) return c.json({ error: "Approve a profile first." }, 404);
    c.header("content-type", "text/markdown; charset=utf-8");
    c.header("content-disposition", 'attachment; filename="my-voice-profile.md"');
    return c.body(toMarkdown(active));
  });

  return routes;
}
