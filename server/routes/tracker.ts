import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { z } from "zod";
import { CHANNELS } from "../channels.ts";
import { localDate } from "../followUpTypes.ts";
import {
  findDuplicateContacts,
  listTracker,
  readTrackerDetail,
  recordStageEvent,
  setDoNotContact,
  undoStageEvent,
} from "../tracker.ts";
import { EVENT_KINDS, MAX_EVENT_NOTE_LENGTH, STAGES, type Stage } from "../trackerTypes.ts";

const StageEventBody = z.object({
  kind: z.enum(EVENT_KINDS),
  note: z.string().trim().max(MAX_EVENT_NOTE_LENGTH).default(""),
  channel: z.enum(CHANNELS).optional(),
  /** The day it happened, if not today. */
  date: z.iso.date().optional(),
});

const DoNotContactBody = z.object({
  doNotContact: z.boolean(),
});

const DuplicateCheckBody = z.object({
  name: z.string().max(200).optional(),
  company: z.string().max(200).optional(),
  email: z.string().max(320).optional(),
  text: z.string().max(50_000).optional(),
  excludeId: z.number().int().positive().optional(),
});

const Id = z.coerce.number().int().positive().catch(0);

export function trackerRoutes(db: DatabaseSync): Hono {
  const routes = new Hono();

  routes.get("/", (c) => {
    const query = c.req.query("q") ?? "";
    const rawStage = c.req.query("stage") ?? "all";
    const stage: Stage | "all" =
      rawStage === "all" || (STAGES as readonly string[]).includes(rawStage) ? (rawStage as Stage | "all") : "all";
    return c.json(listTracker(db, { query, stage }));
  });

  routes.post("/duplicates", async (c) => {
    const body = DuplicateCheckBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Couldn't check duplicates." }, 400);
    return c.json({ matches: findDuplicateContacts(db, body.data) });
  });

  routes.get("/:id", (c) => {
    const detail = readTrackerDetail(db, Id.parse(c.req.param("id")));
    return detail ? c.json(detail) : c.json({ error: "That person is no longer saved." }, 404);
  });

  routes.post("/:id/events", async (c) => {
    const body = StageEventBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) {
      return c.json({ error: `Pick a valid stage and keep notes under ${MAX_EVENT_NOTE_LENGTH} characters.` }, 400);
    }
    const prospectId = Id.parse(c.req.param("id"));
    const { date, ...change } = body.data;
    const today = localDate(new Date());
    if (date && date > today) return c.json({ error: "Pick today or an earlier date." }, 400);
    // Noon, so the day stays the same in nearby time zones.
    const createdAt = date && date !== today ? new Date(`${date}T12:00:00`).toISOString() : undefined;
    const event = recordStageEvent(db, prospectId, { ...change, ...(createdAt && { createdAt }) });
    if (!event) return c.json({ error: "That person is no longer saved." }, 404);
    const detail = readTrackerDetail(db, prospectId);
    return c.json({ event, detail }, 201);
  });

  routes.delete("/events/:eventId", (c) => {
    const result = undoStageEvent(db, Id.parse(c.req.param("eventId")));
    if (!result) return c.json({ error: "That stage update is no longer saved." }, 404);
    return c.json({ detail: readTrackerDetail(db, result.prospectId) });
  });

  routes.put("/:id/do-not-contact", async (c) => {
    const body = DoNotContactBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Invalid Do not contact value." }, 400);
    const prospectId = Id.parse(c.req.param("id"));
    if (!setDoNotContact(db, prospectId, body.data.doNotContact)) {
      return c.json({ error: "That person is no longer saved." }, 404);
    }
    return c.json(readTrackerDetail(db, prospectId));
  });

  return routes;
}
