import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { z } from "zod";
import { MAX_BODY_LENGTH, MAX_SUBJECT_LENGTH } from "../draftTypes.ts";
import { markDraftSent, readTrialSummary, saveTrialFeedback, saveUsualMinutes } from "../trial.ts";
import { isDraftDoNotContact } from "../tracker.ts";
import { RATINGS, REASONS } from "../trialTypes.ts";

const MarkSent = z.object({
  subject: z.string().max(MAX_SUBJECT_LENGTH),
  body: z.string().trim().min(1).max(MAX_BODY_LENGTH),
  extraSeconds: z.number().int().min(0).max(3600).optional(),
});

const Feedback = z.object({
  rating: z.enum(RATINGS),
  reasons: z.array(z.enum(REASONS)).max(REASONS.length).default([]),
});

const UsualMinutes = z.object({
  minutes: z.number().min(0.5).max(120),
});

const Id = z.coerce.number().int().positive().catch(0);

export function trialRoutes(db: DatabaseSync) {
  const routes = new Hono();

  routes.get("/trial", (c) => c.json(readTrialSummary(db)));

  routes.post("/drafts/:id/sent", async (c) => {
    const body = MarkSent.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Write a message before marking it as sent." }, 400);
    const id = Id.parse(c.req.param("id"));
    if (isDraftDoNotContact(db, id)) {
      return c.json({ error: "This person is marked Do not contact. Turn it off on their Tracker page first." }, 403);
    }
    const saved = markDraftSent(
      db,
      id,
      { subject: body.data.subject, body: body.data.body },
      body.data.extraSeconds ?? 0,
    );
    return saved ? c.json(saved) : c.json({ error: "That draft is no longer saved." }, 404);
  });

  routes.put("/trial/events/:eventId/feedback", async (c) => {
    const body = Feedback.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Choose one of the ratings." }, 400);
    const saved = saveTrialFeedback(db, Id.parse(c.req.param("eventId")), body.data.rating, body.data.reasons);
    return saved ? c.json(saved) : c.json({ error: "That sent message is no longer saved." }, 404);
  });

  routes.put("/trial/usual-minutes", async (c) => {
    const body = UsualMinutes.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Enter a number between 0.5 and 120 minutes." }, 400);
    saveUsualMinutes(db, body.data.minutes);
    return c.body(null, 204);
  });

  return routes;
}
