import type { DatabaseSync } from "node:sqlite";
import { Hono } from "hono";
import { z } from "zod";
import {
  addNote,
  deleteNote,
  listDue,
  readFollowUpSettings,
  saveFollowUpSettings,
  skip,
  snooze,
  undoMove,
} from "../followUps.ts";
import { type FollowUpList, HIGHEST_MAX_FOLLOW_UPS, localDate, MAX_NOTE_TEXT_LENGTH, MAX_WAIT_DAYS } from "../followUpTypes.ts";
import { readTrackerDetail } from "../tracker.ts";

const Settings = z.object({
  waitDays: z.number().int().min(1).max(MAX_WAIT_DAYS),
  max: z.number().int().min(0).max(HIGHEST_MAX_FOLLOW_UPS),
});
const Snooze = z.object({ until: z.iso.date() });
const NewNote = z.object({ kind: z.enum(["reply", "chat"]), text: z.string().trim().min(1).max(MAX_NOTE_TEXT_LENGTH) });
const Id = z.coerce.number().int().positive().catch(0);
const NOTHING_DUE = "There's no follow-up to change for this person.";

export function followUpRoutes(db: DatabaseSync) {
  const routes = new Hono();
  const list = (): FollowUpList => ({ settings: readFollowUpSettings(db), due: listDue(db) });

  routes.get("/follow-ups", (c) => c.json(list()));

  routes.put("/follow-ups/settings", async (c) => {
    const body = Settings.safeParse(await c.req.json().catch(() => null));
    if (!body.success) {
      return c.json({ error: `Choose 1 to ${MAX_WAIT_DAYS} business days, and 0 to ${HIGHEST_MAX_FOLLOW_UPS} follow-ups.` }, 400);
    }
    saveFollowUpSettings(db, body.data);
    return c.json(list());
  });

  routes.post("/follow-ups/:id/snooze", async (c) => {
    const body = Snooze.safeParse(await c.req.json().catch(() => null));
    if (!body.success || body.data.until < localDate(new Date())) return c.json({ error: "Pick today or a later date." }, 400);
    const id = Id.parse(c.req.param("id"));
    return snooze(db, id, body.data.until) ? c.json(readTrackerDetail(db, id)) : c.json({ error: NOTHING_DUE }, 409);
  });

  routes.post("/follow-ups/:id/skip", (c) => {
    const id = Id.parse(c.req.param("id"));
    return skip(db, id) ? c.json(readTrackerDetail(db, id)) : c.json({ error: NOTHING_DUE }, 409);
  });

  routes.post("/follow-ups/:id/undo", (c) => {
    const id = Id.parse(c.req.param("id"));
    return undoMove(db, id) ? c.json(readTrackerDetail(db, id)) : c.json({ error: NOTHING_DUE }, 409);
  });

  routes.post("/prospects/:id/notes", async (c) => {
    const body = NewNote.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Add some text first, up to 20,000 characters." }, 400);
    const id = Id.parse(c.req.param("id"));
    return addNote(db, id, body.data.kind, body.data.text)
      ? c.json(readTrackerDetail(db, id), 201)
      : c.json({ error: "That person is no longer saved." }, 404);
  });

  routes.delete("/notes/:id", (c) => {
    const prospectId = deleteNote(db, Id.parse(c.req.param("id")));
    return prospectId === null
      ? c.json({ error: "That text is no longer saved." }, 404)
      : c.json(readTrackerDetail(db, prospectId));
  });

  return routes;
}
